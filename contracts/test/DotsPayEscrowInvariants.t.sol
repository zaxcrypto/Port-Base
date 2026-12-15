// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {DotsPayEscrow} from "../src/DotsPayEscrow.sol";
import {TestToken} from "./mocks/TestToken.sol";

/// @title DotsPayEscrow solvency and lifecycle invariants
/// @notice Proves the escrow's hard rules end to end: a claim dies the second refunds open, a refund
/// only ever pays the deposit's original sender whoever calls it, claim and refund can never both
/// land, and no admin function can move escrowed funds anywhere else.
contract DotsPayEscrowInvariantsTest is Test {
    DotsPayEscrow internal escrow;
    TestToken internal usdc;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice"); // sender
    address internal bob = makeAddr("bob"); // claim destination
    address internal eve = makeAddr("eve"); // anyone else
    address internal treasury = makeAddr("treasury");

    uint256 internal signerKey = 0xA11CE;
    address internal signer;

    bytes32 internal constant RECIPIENT = keccak256("x:12345:salt");
    uint256 internal constant AMOUNT = 25e6;
    uint256 internal constant FEE = 200_000;
    uint256 internal constant DELAY = 7 days;

    function setUp() public {
        signer = vm.addr(signerKey);
        usdc = new TestToken();
        escrow = new DotsPayEscrow(owner, signer, address(usdc), treasury);

        usdc.mint(alice, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _deposit(uint256 total, uint256 fee, uint256 delay) internal returns (uint256 id) {
        vm.prank(alice);
        id = escrow.deposit(address(usdc), total, fee, RECIPIENT, delay);
    }

    function _sign(uint256 key, uint256 id, bytes32 recipient, address to, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, escrow.claimDigest(id, recipient, to, deadline));
        return abi.encodePacked(r, s, v);
    }

    // -- 1. Strict 1-second expiry cutoff on claim -------------------------------------------

    function test_claim_succeedsOneSecondBeforeRefundsOpen() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 refundAt = escrow.getDeposit(id).refundAt;
        vm.warp(refundAt - 1);

        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(usdc.balanceOf(bob), AMOUNT - FEE);
    }

    function test_claim_revertsExactlyAtRefundsOpen() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 refundAt = escrow.getDeposit(id).refundAt;
        vm.warp(refundAt);

        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    /// A valid backend signature, seconds, days or years past expiry, still never claims.
    function testFuzz_claim_alwaysRevertsAtOrPastRefundsOpen(uint256 overtime) public {
        overtime = bound(overtime, 0, 365 days);
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 refundAt = escrow.getDeposit(id).refundAt;
        vm.warp(refundAt + overtime);

        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        assertEq(usdc.balanceOf(bob), 0);
    }

    // -- 2. Refund only opens at refundAt, and only ever pays the sender ----------------------

    function test_refund_revertsOneSecondBeforeRefundsOpen() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 refundAt = escrow.getDeposit(id).refundAt;
        vm.warp(refundAt - 1);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.RefundTooEarly.selector, id, refundAt));
        escrow.refund(id);
    }

    function testFuzz_refund_alwaysRevertsBeforeRefundsOpen(uint256 early) public {
        early = bound(early, 1, DELAY);
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 refundAt = escrow.getDeposit(id).refundAt;
        vm.warp(refundAt - early);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.RefundTooEarly.selector, id, refundAt));
        escrow.refund(id);
    }

    /// Whoever calls refund - the sender, the owner, or a random third party - the full deposit
    /// (principal plus held fee) lands on `d.sender` and the caller's balance never changes.
    function testFuzz_refund_anyCallerPaysTheFullDepositToTheSenderOnly(address caller) public {
        vm.assume(caller != address(0));
        vm.assume(caller != alice);
        vm.assume(caller != address(escrow));
        vm.assume(caller != treasury);
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        vm.warp(escrow.getDeposit(id).refundAt);

        uint256 callerBefore = usdc.balanceOf(caller);
        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(caller);
        escrow.refund(id);

        assertEq(usdc.balanceOf(alice), aliceBefore + AMOUNT);
        assertEq(usdc.balanceOf(caller), callerBefore);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(DotsPayEscrow.Status.Refunded));
    }

    function test_refund_bySenderByOwnerAndByStrangerEachPaysTheSender() public {
        address[3] memory callers = [alice, owner, eve];
        for (uint256 i; i < callers.length; ++i) {
            uint256 id = _deposit(AMOUNT, FEE, DELAY);
            vm.warp(escrow.getDeposit(id).refundAt);
            uint256 aliceBefore = usdc.balanceOf(alice);
            vm.prank(callers[i]);
            escrow.refund(id);
            assertEq(usdc.balanceOf(alice), aliceBefore + AMOUNT);
        }
    }

    // -- 3. Claim and refund can never both land ----------------------------------------------

    function test_refund_revertsWhenCalledTwice() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        vm.warp(escrow.getDeposit(id).refundAt);
        escrow.refund(id);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.NotHeld.selector, id));
        escrow.refund(id);
    }

    function test_claim_revertsAfterRefund() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.warp(escrow.getDeposit(id).refundAt);
        escrow.refund(id);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.NotHeld.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    /// Same block, same timestamp: the instant refunds open, a claim carrying a still-valid
    /// signature reverts while the refund goes through - the race has exactly one winner.
    function test_refundWinsTheRaceTheSecondRefundsOpen() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        vm.warp(escrow.getDeposit(id).refundAt);
        // A signature minted after expiry, still inside its own deadline, dies on the window check.
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        vm.prank(eve);
        escrow.refund(id);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(DotsPayEscrow.Status.Refunded));
    }

    // -- 4. No admin drain: the owner cannot move escrowed funds anywhere ----------------------

    /// Every admin power exercised over a live deposit leaves the escrowed balance exactly where it
    /// was: signer rotation can't claim it (the old deposit still needs Held + unexpired + the right
    /// recipient), treasury rotation can't touch it, pausing can't freeze it, and there is no
    /// rescue/withdraw for the owner to call - the only exit is still the sender's refund.
    function test_admin_powersCannotMoveEscrowedFunds() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);

        vm.startPrank(owner);
        escrow.setClaimSigner(eve); // rotated signer: new key can only sign claims for the old window anyway
        escrow.setTreasury(eve); // treasury only ever receives the fee of a claim
        escrow.setTokenAllowed(address(usdc), false); // blocks new deposits, not this one
        escrow.pause(); // pauses claims and deposits; refunds still run
        escrow.unpause();
        vm.stopPrank();

        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        assertEq(usdc.balanceOf(eve), 0);
        assertEq(usdc.balanceOf(owner), 0);

        // Paused or not, once the window closes the only way out is the sender's own refund.
        vm.warp(escrow.getDeposit(id).refundAt);
        vm.prank(owner);
        escrow.pause();
        vm.prank(eve);
        escrow.refund(id);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(usdc.balanceOf(eve), 0);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(DotsPayEscrow.Status.Refunded));
    }

    /// A rotated signer can still sign claims inside the window - that is the designed trust in the
    /// backend key - but even owner-signed claims die at refundAt like everyone else's.
    function test_admin_signedClaimStillDiesAtRefundsOpen() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        uint256 eveKey = 0xE7E;
        vm.prank(owner);
        escrow.setClaimSigner(vm.addr(eveKey));

        vm.warp(escrow.getDeposit(id).refundAt);
        // A signature minted after expiry, still inside its own deadline, dies on the window check.
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory forged = _sign(eveKey, id, RECIPIENT, owner, deadline);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, owner, deadline, forged);
        assertEq(usdc.balanceOf(owner), 0);
    }

    // -- 5. Refund path is unstoppable ----------------------------------------------------------

    /// Pausing the contract can stop new deposits and claims, but never a due refund.
    function test_refund_runsWhilePaused() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        vm.prank(owner);
        escrow.pause();
        vm.warp(escrow.getDeposit(id).refundAt);
        vm.prank(eve);
        escrow.refund(id);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    /// Pausing mid-window does not trap funds either: claims still work... until they don't.
    function test_pause_stopsClaimsButNeverRefunds() public {
        uint256 id = _deposit(AMOUNT, FEE, DELAY);
        vm.prank(owner);
        escrow.pause();
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        vm.warp(escrow.getDeposit(id).refundAt);
        escrow.refund(id); // pause cannot touch it
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }
}
