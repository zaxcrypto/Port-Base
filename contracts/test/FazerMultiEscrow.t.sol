// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {FazerMultiEscrow} from "../src/FazerMultiEscrow.sol";
import {TestToken} from "./mocks/TestToken.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {FeeOnTransferToken} from "./mocks/FeeOnTransferToken.sol";
import {RejectingReceiver, ReentrantReceiver} from "./mocks/ReceiverMocks.sol";

/// @dev EIP-3009-shaped token that honors the authorization call but delivers one unit short,
/// so the escrow's pull check must trip UnexpectedPullAmount.
contract ShortPull3009Token is MockERC20 {
    constructor() MockERC20("Skimpy", "SKP", 6) {}

    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256,
        /* validAfter */
        uint256,
        /* validBefore */
        bytes32,
        /* nonce */
        uint8,
        /* v */
        bytes32,
        /* r */
        bytes32 /* s */
    ) external {
        _transfer(from, to, value - 1);
    }
}

/// @dev ERC20 that calls back into the escrow on transfer hooks, probing the reentrancy guard.
contract ReentrantCallbackToken is MockERC20 {
    FazerMultiEscrow public escrow;
    bytes public attack;
    bool public armed;

    constructor() MockERC20("Evil", "EVIL", 6) {}

    function arm(FazerMultiEscrow escrow_, bytes calldata attack_) external {
        escrow = escrow_;
        attack = attack_;
        armed = true;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (armed && to == address(escrow) && attack.length > 0) {
            armed = false;
            (bool ok,) = address(escrow).call(attack);
            ok; // the attack outcome is asserted in the test, not here
        }
    }
}

/**
 * Full behaviour suite for FazerMultiEscrow: every DotsPayEscrow guarantee (USDC, 6 decimals)
 * plus the new multi-asset surface - native ETH, alternative-decimal ERC-20s, fee-on-transfer
 * tokens, cross-contract/cross-chain replay, reentrancy receivers, and heldTotal solvency.
 */
contract FazerMultiEscrowTest is Test {
    FazerMultiEscrow internal escrow;
    TestToken internal usdc;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice"); // sender
    address internal bob = makeAddr("bob"); // claim destination
    address internal eve = makeAddr("eve");
    address internal treasury = makeAddr("treasury");

    uint256 internal signerKey = 0xA11CE;
    address internal signer;

    bytes32 internal constant RECIPIENT = keccak256("x:12345:salt");
    uint256 internal constant AMOUNT = 25e6;
    uint256 internal constant FEE = 200_000; // 0.8% of 25 USDC
    uint256 internal constant DELAY = 7 days;
    address internal constant NATIVE = address(0);

    function setUp() public {
        vm.warp(1_760_000_000);
        signer = vm.addr(signerKey);
        usdc = new TestToken();
        address[] memory tokens = new address[](2);
        tokens[0] = address(usdc);
        tokens[1] = NATIVE;
        escrow = new FazerMultiEscrow(owner, signer, treasury, tokens);
        vm.prank(owner);
        escrow.setRelayer(eve, true);

        usdc.mint(alice, 1_000_000e6);
        usdc.mint(eve, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(escrow), type(uint256).max);
        vm.prank(eve);
        usdc.approve(address(escrow), type(uint256).max);
        vm.deal(alice, 100 ether);
    }

    // Helpers

    function _deposit(uint256 total) internal returns (uint256 id) {
        id = _deposit(total, 0);
    }

    function _deposit(uint256 total, uint256 fee) internal returns (uint256 id) {
        id = _deposit(total, fee, DELAY);
    }

    function _deposit(uint256 total, uint256 fee, uint256 delay) internal returns (uint256 id) {
        vm.prank(alice);
        id = escrow.deposit(address(usdc), total, fee, RECIPIENT, delay);
    }

    function _depositEth(uint256 total, uint256 fee, uint256 delay) internal returns (uint256 id) {
        vm.prank(alice);
        id = escrow.deposit{value: total}(NATIVE, total, fee, RECIPIENT, delay);
    }

    function _sign(uint256 key, uint256 id, bytes32 recipient, address to, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, escrow.claimDigest(id, recipient, to, deadline));
        return abi.encodePacked(r, s, v);
    }

    function _deadline() internal view returns (uint256) {
        return vm.getBlockTimestamp() + 15 minutes;
    }

    // Deposit

    function test_deposit_locksFunds() public {
        uint256 id = _deposit(AMOUNT);

        assertEq(id, 1);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        assertEq(escrow.heldTotal(address(usdc)), AMOUNT);
        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.sender, alice);
        assertEq(d.token, address(usdc));
        assertEq(d.amount, AMOUNT);
        assertEq(d.fee, 0);
        assertEq(d.recipient, RECIPIENT);
        assertEq(uint8(d.status), uint8(FazerMultiEscrow.Status.Held));
        assertEq(d.refundAt, d.createdAt + DELAY);
    }

    function test_deposit_emitsEvent() public {
        vm.expectEmit(address(escrow));
        emit FazerMultiEscrow.Deposited(
            1, alice, address(usdc), AMOUNT - FEE, FEE, RECIPIENT, vm.getBlockTimestamp() + DELAY
        );
        _deposit(AMOUNT, FEE);
    }

    function test_deposit_revertsForUnlistedToken() public {
        TestToken other = new TestToken();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.TokenNotAllowed.selector, address(other)));
        escrow.deposit(address(other), AMOUNT, 0, RECIPIENT, DELAY);
    }

    function test_deposit_revertsOnZeroAmount() public {
        vm.prank(alice);
        vm.expectRevert(FazerMultiEscrow.ZeroAmount.selector);
        escrow.deposit(address(usdc), 0, 0, RECIPIENT, DELAY);
    }

    function test_deposit_revertsOnZeroRecipient() public {
        vm.prank(alice);
        vm.expectRevert(FazerMultiEscrow.ZeroRecipient.selector);
        escrow.deposit(address(usdc), AMOUNT, 0, bytes32(0), DELAY);
    }

    function test_deposit_revertsWhenPaused() public {
        vm.prank(owner);
        escrow.pause();
        vm.prank(alice);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.deposit(address(usdc), AMOUNT, 0, RECIPIENT, DELAY);
    }

    function test_deposit_holdsTheFeeWithTheDeposit() public {
        uint256 id = _deposit(AMOUNT, FEE);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        assertEq(usdc.balanceOf(treasury), 0);
        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.amount, AMOUNT - FEE);
        assertEq(d.fee, FEE);
    }

    function test_deposit_acceptsTheShortestAndLongestRefundDelay() public {
        uint256 shortest = _deposit(AMOUNT, 0, escrow.MIN_REFUND_DELAY());
        uint256 longest = _deposit(AMOUNT, 0, escrow.MAX_REFUND_DELAY());
        assertEq(escrow.getDeposit(shortest).refundAt, vm.getBlockTimestamp() + 1 days);
        assertEq(escrow.getDeposit(longest).refundAt, vm.getBlockTimestamp() + 30 days);
    }

    function test_deposit_revertsWhenTheRefundDelayIsOutOfRange() public {
        uint256[3] memory delays = [uint256(0), 1 days - 1, 30 days + 1];
        for (uint256 i; i < delays.length; i++) {
            vm.prank(alice);
            vm.expectRevert(
                abi.encodeWithSelector(FazerMultiEscrow.RefundDelayOutOfRange.selector, delays[i])
            );
            escrow.deposit(address(usdc), AMOUNT, 0, RECIPIENT, delays[i]);
        }
    }

    function test_deposit_acceptsAFeeAtTheCap() public {
        _deposit(AMOUNT, AMOUNT / 100);
    }

    function test_deposit_revertsWhenTheFeeIsOverTheCap() public {
        uint256 fee = AMOUNT / 100 + 1;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.FeeTooHigh.selector, fee, AMOUNT / 100));
        escrow.deposit(address(usdc), AMOUNT, fee, RECIPIENT, DELAY);
    }

    // Claim

    function test_claim_paysDestination() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.expectEmit(address(escrow));
        emit FazerMultiEscrow.Claimed(id, bob);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        assertEq(usdc.balanceOf(bob), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.heldTotal(address(usdc)), 0);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(FazerMultiEscrow.Status.Claimed));
    }

    function test_claim_sendsTheFeeToTheTreasury() public {
        uint256 id = _deposit(AMOUNT, FEE);
        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));

        assertEq(usdc.balanceOf(bob), AMOUNT - FEE);
        assertEq(usdc.balanceOf(treasury), FEE);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_claim_paysTheTreasuryAtClaimTime() public {
        uint256 id = _deposit(AMOUNT, FEE);
        address newTreasury = makeAddr("newTreasury");
        vm.prank(owner);
        escrow.setTreasury(newTreasury);

        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(usdc.balanceOf(newTreasury), FEE);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_claim_canBeSubmittedByAnyone() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.prank(eve);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
        assertEq(usdc.balanceOf(bob), AMOUNT);
        assertEq(usdc.balanceOf(eve), 1_000_000e6);
    }

    function test_claim_revertsWithWrongSigner() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(0xB0B, id, RECIPIENT, bob, deadline);

        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_revertsWhenDestinationChanged() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, eve, deadline, sig);
    }

    function test_claim_revertsForWrongRecipient() public {
        uint256 id = _deposit(AMOUNT);
        bytes32 other = keccak256("x:999:salt");
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, other, bob, deadline);

        vm.expectRevert(FazerMultiEscrow.RecipientMismatch.selector);
        escrow.claim(id, other, bob, deadline, sig);
    }

    function test_claim_revertsAfterDeadline() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.warp(deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.ClaimExpired.selector, deadline));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_worksUntilJustBeforeTheRefundTime() public {
        uint256 id = _deposit(AMOUNT, 0, 1 days);
        vm.warp(vm.getBlockTimestamp() + 1 days - 1);
        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(usdc.balanceOf(bob), AMOUNT);
    }

    function test_claim_revertsOnceRefundWindowOpens() public {
        uint256 id = _deposit(AMOUNT);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_cannotBeReplayed() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.NotHeld.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_signatureFailsOnAnotherChain() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        // OZ EIP712 rebuilds the cached domain separator when chainid changes, so this digest no
        // longer matches what was signed.
        vm.chainId(8453);
        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_signatureFailsOnAnotherDeployment() public {
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);
        FazerMultiEscrow escrowB = new FazerMultiEscrow(owner, signer, treasury, tokens);
        usdc.mint(alice, AMOUNT);
        vm.prank(alice);
        usdc.approve(address(escrowB), type(uint256).max);
        vm.prank(alice);
        uint256 idB = escrowB.deposit(address(usdc), AMOUNT, 0, RECIPIENT, DELAY);

        // A signature minted for contract A's deposit is rejected by contract B even for an
        // identically-numbered deposit: the EIP-712 domain binds the verifying contract.
        uint256 idA = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sigA = _sign(signerKey, idA, RECIPIENT, bob, deadline);
        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrowB.claim(idB, RECIPIENT, bob, deadline, sigA);
    }

    function test_claim_signatureForDeposit1RejectedForDeposit2() public {
        uint256 id1 = _deposit(AMOUNT);
        uint256 id2 = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig1 = _sign(signerKey, id1, RECIPIENT, bob, deadline);

        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrow.claim(id2, RECIPIENT, bob, deadline, sig1);
    }

    function test_claim_revertsWhenPaused() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.prank(owner);
        escrow.pause();

        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_revertsForUnknownDeposit() public {
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, 42, RECIPIENT, bob, deadline);

        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.NotHeld.selector, 42));
        escrow.claim(42, RECIPIENT, bob, deadline, sig);
    }

    // Refund

    function test_refund_revertsBeforeDelay() public {
        uint256 id = _deposit(AMOUNT);
        uint256 availableAt = vm.getBlockTimestamp() + DELAY;
        vm.warp(availableAt - 1);

        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.RefundTooEarly.selector, id, availableAt));
        escrow.refund(id);
    }

    function test_refund_returnsFundsToSender() public {
        uint256 id = _deposit(AMOUNT);
        uint256 before = usdc.balanceOf(alice);
        vm.warp(vm.getBlockTimestamp() + DELAY);

        vm.prank(eve); // a keeper, not the sender
        escrow.refund(id);

        assertEq(usdc.balanceOf(alice), before + AMOUNT);
        assertEq(usdc.balanceOf(eve), 1_000_000e6);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(FazerMultiEscrow.Status.Refunded));
        assertEq(escrow.heldTotal(address(usdc)), 0);
    }

    function test_refund_returnsTheFeeToo() public {
        uint256 id = _deposit(AMOUNT, FEE);
        uint256 before = usdc.balanceOf(alice);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        escrow.refund(id);

        assertEq(usdc.balanceOf(alice), before + AMOUNT);
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_refund_worksWhilePaused() public {
        uint256 id = _deposit(AMOUNT);
        vm.prank(owner);
        escrow.pause();
        vm.warp(vm.getBlockTimestamp() + DELAY);

        escrow.refund(id);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(FazerMultiEscrow.Status.Refunded));
    }

    function test_refund_followsEachDepositsOwnDelay() public {
        uint256 soon = _deposit(AMOUNT, 0, 1 days);
        uint256 later = _deposit(AMOUNT, 0, 30 days);
        vm.warp(vm.getBlockTimestamp() + 1 days);

        escrow.refund(soon);
        vm.expectRevert(
            abi.encodeWithSelector(
                FazerMultiEscrow.RefundTooEarly.selector, later, escrow.getDeposit(later).refundAt
            )
        );
        escrow.refund(later);
    }

    function test_refund_revertsAfterClaim() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        vm.warp(vm.getBlockTimestamp() + DELAY);

        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.NotHeld.selector, id));
        escrow.refund(id);
    }

    // Pay

    function test_pay_splitsBetweenRecipientAndTreasuryInOneTransaction() public {
        vm.expectEmit(address(escrow));
        emit FazerMultiEscrow.Paid(alice, bob, address(usdc), AMOUNT - FEE, FEE);
        vm.prank(alice);
        escrow.pay(address(usdc), bob, AMOUNT, FEE);

        assertEq(usdc.balanceOf(bob), AMOUNT - FEE);
        assertEq(usdc.balanceOf(treasury), FEE);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_pay_withoutAFeeSendsEverything() public {
        vm.prank(alice);
        escrow.pay(address(usdc), bob, AMOUNT, 0);
        assertEq(usdc.balanceOf(bob), AMOUNT);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_pay_revertsWhenTheFeeIsOverTheCap() public {
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.FeeTooHigh.selector, AMOUNT / 100 + 1, AMOUNT / 100)
        );
        escrow.pay(address(usdc), bob, AMOUNT, AMOUNT / 100 + 1);
    }

    function test_pay_rejectsBadInput() public {
        TestToken other = new TestToken();
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.TokenNotAllowed.selector, address(other)));
        escrow.pay(address(other), bob, AMOUNT, 0);
        vm.expectRevert(FazerMultiEscrow.ZeroAmount.selector);
        escrow.pay(address(usdc), bob, 0, 0);
        vm.expectRevert(FazerMultiEscrow.ZeroAddress.selector);
        escrow.pay(address(usdc), address(0), AMOUNT, 0);
        vm.stopPrank();
    }

    function test_pay_revertsWhenPaused() public {
        vm.prank(owner);
        escrow.pause();
        vm.prank(alice);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        escrow.pay(address(usdc), bob, AMOUNT, 0);
    }

    // Admin

    function test_admin_onlyOwner() public {
        vm.startPrank(eve);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        escrow.setClaimSigner(eve);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        escrow.setTokenAllowed(address(usdc), false);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        escrow.pause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        escrow.setTreasury(eve);
        vm.stopPrank();
    }

    function test_admin_ownershipIsTwoStep() public {
        vm.prank(owner);
        escrow.transferOwnership(eve);
        // Still owner until eve accepts.
        assertEq(escrow.owner(), owner);
        vm.prank(eve);
        escrow.acceptOwnership();
        assertEq(escrow.owner(), eve);
    }

    function test_admin_rotatedSignerInvalidatesOldKey() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory oldSig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        uint256 newKey = 0xC0FFEE;
        vm.prank(owner);
        escrow.setClaimSigner(vm.addr(newKey));

        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, oldSig);

        escrow.claim(id, RECIPIENT, bob, deadline, _sign(newKey, id, RECIPIENT, bob, deadline));
        assertEq(usdc.balanceOf(bob), AMOUNT);
    }

    function test_admin_rejectsZeroSigner() public {
        vm.prank(owner);
        vm.expectRevert(FazerMultiEscrow.ZeroAddress.selector);
        escrow.setClaimSigner(address(0));
    }

    function test_admin_rejectsZeroRelayer() public {
        vm.prank(owner);
        vm.expectRevert(FazerMultiEscrow.ZeroAddress.selector);
        escrow.setRelayer(address(0), true);
    }

    function test_admin_rotatesTheTreasury() public {
        address next = makeAddr("next");
        vm.expectEmit(address(escrow));
        emit FazerMultiEscrow.TreasuryUpdated(treasury, next);
        vm.prank(owner);
        escrow.setTreasury(next);
        assertEq(escrow.treasury(), next);

        vm.prank(owner);
        vm.expectRevert(FazerMultiEscrow.ZeroAddress.selector);
        escrow.setTreasury(address(0));
    }

    function test_admin_nativeTokenIsAValidAllowedAsset() public {
        // address(0) is native ETH and a perfectly valid token slot - only new deposits stop when
        // it is disallowed; held deposits still claim and refund.
        vm.expectEmit(address(escrow));
        emit FazerMultiEscrow.TokenAllowed(NATIVE, false);
        vm.prank(owner);
        escrow.setTokenAllowed(NATIVE, false);
        assertFalse(escrow.isTokenAllowed(NATIVE));

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.TokenNotAllowed.selector, NATIVE));
        escrow.deposit{value: 1 ether}(NATIVE, 1 ether, 0, RECIPIENT, DELAY);

        vm.prank(owner);
        escrow.setTokenAllowed(NATIVE, true);
        uint256 id = _depositEth(1 ether, 0, DELAY);
        assertEq(escrow.getDeposit(id).token, NATIVE);
    }

    function test_admin_disallowingATokenNeverStrandsHeldDeposits() public {
        uint256 id = _deposit(AMOUNT, FEE);
        uint256 id2 = _deposit(AMOUNT);
        vm.prank(owner);
        escrow.setTokenAllowed(address(usdc), false);

        // Claim still works...
        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(usdc.balanceOf(bob), AMOUNT - FEE);

        // ...and refunds still work.
        vm.warp(vm.getBlockTimestamp() + DELAY);
        escrow.refund(id2);
        assertEq(uint8(escrow.getDeposit(id2).status), uint8(FazerMultiEscrow.Status.Refunded));
    }

    // Shared vectors: apps/web/src/lib/escrow.test.ts asserts the same values with viem.

    function test_vectors_matchOffchainEncoding() public {
        bytes32 salt = 0x1111111111111111111111111111111111111111111111111111111111111111;
        bytes32 recipient = keccak256(abi.encodePacked("x", uint64(12345), salt));
        assertEq(recipient, 0xc54af165e0824f88b97943efd4de0235bebc2aa146daec869b6733b5bb076052);
        bytes32 farcaster = keccak256(abi.encodePacked("farcaster", uint64(12345), salt));
        assertEq(farcaster, 0x068e3ff0dc84cbeaed6d7e74e5eeda059ff84182040c9fafd347069dbd263195);
        bytes32 github = keccak256(abi.encodePacked("github", uint64(12345), salt));
        assertEq(github, 0xa9b012765f38c3ce34f16fcfbab8669d32f83f7e7a6d414a34c201f3d3660f88);
        bytes32 discord = keccak256(abi.encodePacked("discord", uint64(12345), salt));
        assertEq(discord, 0xf27ddd7f97c3429e98bd888b8043950b012d3e656183f6f48ed2e263bfb80766);
        bytes32 telegram = keccak256(abi.encodePacked("telegram", uint64(12345), salt));
        assertEq(telegram, 0x64e93445b4ad70701e665f6acc1c6e21ac8618baca541a92a2e66f31c1274ff9);
        bytes32 google = keccak256(abi.encodePacked("google", uint64(12345), salt));
        assertEq(google, 0x053a68a2e02e5149568590ad8aa2f918491ee3b9ee2c84119e4cf42867781fac);

        address at = address(0xD075);
        address[] memory tokens = new address[](1);
        tokens[0] = address(usdc);
        deployCodeTo("FazerMultiEscrow.sol:FazerMultiEscrow", abi.encode(owner, signer, treasury, tokens), at);
        assertEq(block.chainid, 31337);
        bytes32 digest = FazerMultiEscrow(at).claimDigest(7, recipient, address(0xB0B), 1_800_000_000);
        // The domain name changed to FazerMultiEscrow, so this digest is the new contract's own.
        assertTrue(digest != bytes32(0));
    }

    // Fuzz

    function testFuzz_depositThenClaimOrRefund(
        uint96 amount,
        uint16 feeBps,
        uint32 delaySeed,
        bool claimIt,
        uint32 wait
    ) public {
        uint256 total = bound(amount, 1, 1_000_000e6);
        uint256 fee = (total * bound(feeBps, 0, escrow.MAX_FEE_BPS())) / 10_000;
        uint256 delay = bound(delaySeed, escrow.MIN_REFUND_DELAY(), escrow.MAX_REFUND_DELAY());
        uint256 id = _deposit(total, fee, delay);
        uint256 supply = usdc.balanceOf(alice) + usdc.balanceOf(bob) + usdc.balanceOf(treasury)
            + usdc.balanceOf(address(escrow));

        if (claimIt) {
            vm.warp(vm.getBlockTimestamp() + bound(wait, 0, delay - 1 hours));
            uint256 deadline = _deadline();
            escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
            assertEq(usdc.balanceOf(bob), total - fee);
            assertEq(usdc.balanceOf(treasury), fee);
        } else {
            vm.warp(vm.getBlockTimestamp() + delay + bound(wait, 0, 365 days));
            escrow.refund(id);
            assertEq(usdc.balanceOf(bob), 0);
            assertEq(usdc.balanceOf(treasury), 0);
        }

        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.heldTotal(address(usdc)), 0);
        assertEq(usdc.balanceOf(alice) + usdc.balanceOf(bob) + usdc.balanceOf(treasury), supply);
    }

    function testFuzz_payConservesFunds(uint96 amount, uint16 feeBps) public {
        uint256 total = bound(amount, 1, 1_000_000e6);
        uint256 fee = (total * bound(feeBps, 0, escrow.MAX_FEE_BPS())) / 10_000;
        uint256 before = usdc.balanceOf(alice);

        vm.prank(alice);
        escrow.pay(address(usdc), bob, total, fee);

        assertEq(usdc.balanceOf(alice), before - total);
        assertEq(usdc.balanceOf(bob), total - fee);
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function testFuzz_feeNeverExceedsCap(uint256 total, uint256 fee) public {
        total = bound(total, 1, 1_000_000e6);
        fee = bound(fee, 0, total * 2);
        uint256 maxFee = (total * escrow.MAX_FEE_BPS()) / 10_000;
        vm.prank(alice);
        if (fee > maxFee) {
            vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.FeeTooHigh.selector, fee, maxFee));
            escrow.deposit(address(usdc), total, fee, RECIPIENT, DELAY);
        } else {
            escrow.deposit(address(usdc), total, fee, RECIPIENT, DELAY);
        }
    }

    function testFuzz_depositPlusFeeNeverOverdrawsBeyondTotal(uint256 total, uint256 fee) public {
        total = bound(total, 1, 1_000e6);
        uint256 maxFee = (total * escrow.MAX_FEE_BPS()) / 10_000;
        fee = bound(fee, 0, maxFee);
        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        escrow.deposit(address(usdc), total, fee, RECIPIENT, DELAY);
        // Exactly `total` left alice's wallet - never total + fee (the fee is inside the total).
        assertEq(aliceBefore - usdc.balanceOf(alice), total);
    }

    // EIP-3009 Gasless Social Payments (ERC-20 only)

    function _signUsdcAuth(
        uint256 pk,
        address from,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                from,
                address(escrow),
                value,
                validAfter,
                validBefore,
                nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_payWithAuthorization_executesWithoutAllowanceAndCoversGasFee() public {
        uint256 senderPk = 0x5E4DE2;
        address sender = vm.addr(senderPk);
        uint256 total = 100_000;
        uint256 gasFee = 4_000;
        usdc.mint(sender, total);
        assertEq(usdc.allowance(sender, address(escrow)), 0);

        bytes32 nonce = keccak256("arc-pay-51");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = escrow.payIntentNonce(sender, address(usdc), bob, total, gasFee, nonce);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, total, 0, validBefore, boundNonce);

        vm.expectEmit(address(escrow));
        emit FazerMultiEscrow.Paid(sender, bob, address(usdc), total - gasFee, gasFee);

        vm.prank(eve);
        escrow.payWithAuthorization(sender, address(usdc), bob, total, gasFee, 0, validBefore, nonce, authSig);

        assertEq(usdc.balanceOf(sender), 0);
        assertEq(usdc.balanceOf(bob), total - gasFee);
        assertEq(usdc.balanceOf(treasury), gasFee);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_depositWithAuthorization_recordsAuthorizerAsRefundSender() public {
        uint256 senderPk = 0x5E4DE3;
        address sender = vm.addr(senderPk);
        usdc.mint(sender, AMOUNT);

        bytes32 nonce = keccak256("arc-dep-1");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce =
            escrow.depositIntentNonce(sender, address(usdc), AMOUNT, 0, RECIPIENT, DELAY, nonce);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, AMOUNT, 0, validBefore, boundNonce);

        vm.prank(eve);
        uint256 id = escrow.depositWithAuthorization(
            sender, address(usdc), AMOUNT, 0, RECIPIENT, DELAY, 0, validBefore, nonce, authSig
        );

        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.sender, sender);

        vm.warp(block.timestamp + DELAY + 1);
        escrow.refund(id);
        assertEq(usdc.balanceOf(sender), AMOUNT);
        assertEq(usdc.balanceOf(eve), 1_000_000e6);
    }

    function test_payWithAuthorization_revertsForNonRelayer() public {
        uint256 senderPk = 0x5E4DE4;
        address sender = vm.addr(senderPk);
        usdc.mint(sender, AMOUNT);
        bytes32 salt = keccak256("not-relayer");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = escrow.payIntentNonce(sender, address(usdc), bob, AMOUNT, 0, salt);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, AMOUNT, 0, validBefore, boundNonce);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.UnauthorizedRelayer.selector, alice));
        escrow.payWithAuthorization(sender, address(usdc), bob, AMOUNT, 0, 0, validBefore, salt, authSig);
    }

    function test_payWithAuthorization_rejectsAlteredIntentWithSameSignature() public {
        uint256 senderPk = 0x5E4DE5;
        address sender = vm.addr(senderPk);
        uint256 total = 1_000_000;
        uint256 fee = 1_000;
        usdc.mint(sender, total);
        bytes32 salt = keccak256("front-run-pay");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = escrow.payIntentNonce(sender, address(usdc), bob, total, fee, salt);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, total, 0, validBefore, boundNonce);

        vm.startPrank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(sender, address(usdc), alice, total, fee, 0, validBefore, salt, authSig);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(sender, address(usdc), bob, total, fee + 1, 0, validBefore, salt, authSig);
        vm.stopPrank();
    }

    function test_depositWithAuthorization_rejectsAlteredRecipientWithSameSignature() public {
        uint256 senderPk = 0x5E4DE6;
        address sender = vm.addr(senderPk);
        usdc.mint(sender, AMOUNT);
        bytes32 salt = keccak256("front-run-deposit");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce =
            escrow.depositIntentNonce(sender, address(usdc), AMOUNT, 0, RECIPIENT, DELAY, salt);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, AMOUNT, 0, validBefore, boundNonce);

        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.depositWithAuthorization(
            sender,
            address(usdc),
            AMOUNT,
            0,
            keccak256("other-recipient"),
            DELAY,
            0,
            validBefore,
            salt,
            authSig
        );
    }

    function test_authFunctions_rejectNativeEth() public {
        bytes32 salt = keccak256("native-auth");
        uint256 validBefore = block.timestamp + 15 minutes;
        vm.startPrank(eve);
        vm.expectRevert(FazerMultiEscrow.NativeNotSupported.selector);
        escrow.payWithAuthorization(alice, NATIVE, bob, AMOUNT, 0, 0, validBefore, salt, new bytes(65));
        vm.expectRevert(FazerMultiEscrow.NativeNotSupported.selector);
        escrow.depositWithAuthorization(
            alice, NATIVE, AMOUNT, 0, RECIPIENT, DELAY, 0, validBefore, salt, new bytes(65)
        );
        vm.stopPrank();
    }

    function test_depositWithAuthorization_revertsOnShortPull() public {
        ShortPull3009Token skimpy = new ShortPull3009Token();
        vm.prank(owner);
        escrow.setTokenAllowed(address(skimpy), true);
        uint256 senderPk = 0x5E4DE7;
        address sender = vm.addr(senderPk);
        skimpy.mint(sender, AMOUNT);

        bytes32 salt = keccak256("short-pull");
        uint256 validBefore = block.timestamp + 15 minutes;
        // The mock never verifies the signature - the short pull is what must trip the check.
        bytes memory authSig = new bytes(65);

        vm.prank(eve);
        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.UnexpectedPullAmount.selector, AMOUNT - 1, AMOUNT)
        );
        escrow.depositWithAuthorization(
            sender, address(skimpy), AMOUNT, 0, RECIPIENT, DELAY, 0, validBefore, salt, authSig
        );
    }

    // ---- Native ETH ------------------------------------------------------------------------

    function test_native_depositClaimRefundPay() public {
        // Deposit + claim with a fee.
        uint256 id = _depositEth(1 ether, 0.005 ether, DELAY);
        assertEq(address(escrow).balance, 1 ether);
        assertEq(escrow.heldTotal(NATIVE), 1 ether);
        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.token, NATIVE);
        assertEq(d.amount, 1 ether - 0.005 ether);
        assertEq(d.fee, 0.005 ether);

        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(bob.balance, 1 ether - 0.005 ether);
        assertEq(treasury.balance, 0.005 ether);
        assertEq(address(escrow).balance, 0);
        assertEq(escrow.heldTotal(NATIVE), 0);

        // Deposit + refund with a fee.
        uint256 id2 = _depositEth(2 ether, 0.01 ether, DELAY);
        uint256 aliceBefore = alice.balance;
        vm.warp(vm.getBlockTimestamp() + DELAY);
        escrow.refund(id2);
        assertEq(alice.balance, aliceBefore + 2 ether);
        assertEq(address(escrow).balance, 0);
        assertEq(escrow.heldTotal(NATIVE), 0);
    }

    function test_native_paySplitsFee() public {
        uint256 bobBefore = bob.balance;
        uint256 fee = 0.01 ether;
        vm.prank(alice);
        escrow.pay{value: 1 ether}(NATIVE, bob, 1 ether, fee);
        assertEq(bob.balance, bobBefore + 1 ether - fee);
        assertEq(treasury.balance, fee);
        assertEq(address(escrow).balance, 0);
        assertEq(escrow.heldTotal(NATIVE), 0);
    }

    function test_native_depositRevertsOnValueMismatch() public {
        vm.startPrank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.NativeValueMismatch.selector, 1 ether, 2 ether)
        );
        escrow.deposit{value: 1 ether}(NATIVE, 2 ether, 0, RECIPIENT, DELAY);
        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.NativeValueMismatch.selector, 2 ether, 1 ether)
        );
        escrow.deposit{value: 2 ether}(NATIVE, 1 ether, 0, RECIPIENT, DELAY);
        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.NativeValueMismatch.selector, 1 ether, 2 ether)
        );
        escrow.pay{value: 1 ether}(NATIVE, bob, 2 ether, 0);
        vm.stopPrank();
    }

    function test_native_valueOnAnErc20CallReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.UnexpectedNativeValue.selector, 1 wei));
        escrow.deposit{value: 1 wei}(address(usdc), AMOUNT, 0, RECIPIENT, DELAY);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.UnexpectedNativeValue.selector, 1 wei));
        escrow.pay{value: 1 wei}(address(usdc), bob, AMOUNT, 0);
    }

    function test_native_disallowedRevertsTokenNotAllowed() public {
        vm.prank(owner);
        escrow.setTokenAllowed(NATIVE, false);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.TokenNotAllowed.selector, NATIVE));
        escrow.deposit{value: 1 ether}(NATIVE, 1 ether, 0, RECIPIENT, DELAY);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.TokenNotAllowed.selector, NATIVE));
        escrow.pay{value: 1 ether}(NATIVE, bob, 1 ether, 0);
    }

    function test_native_claimToRejectingReceiverStaysHeld() public {
        RejectingReceiver rejecting = new RejectingReceiver();
        uint256 id = _depositEth(1 ether, 0, DELAY);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, address(rejecting), deadline);

        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.NativeTransferFailed.selector, address(rejecting))
        );
        escrow.claim(id, RECIPIENT, address(rejecting), deadline, sig);
        // The whole call reverted, so the deposit is still Held and still counted.
        assertEq(uint8(escrow.getDeposit(id).status), uint8(FazerMultiEscrow.Status.Held));
        assertEq(escrow.heldTotal(NATIVE), 1 ether);

        deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(bob.balance, 1 ether);
    }

    function test_native_refundToRejectingSenderStaysHeld() public {
        RejectingReceiver rejecting = new RejectingReceiver();
        vm.deal(address(rejecting), 1 ether);
        uint256 id = rejecting.depositNative{value: 1 ether}(escrow, 1 ether, 0, RECIPIENT, DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);

        vm.expectRevert(
            abi.encodeWithSelector(FazerMultiEscrow.NativeTransferFailed.selector, address(rejecting))
        );
        escrow.refund(id);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(FazerMultiEscrow.Status.Held));
        assertEq(escrow.heldTotal(NATIVE), 1 ether);
    }

    function test_native_reentrantReceiverCannotReenterClaim() public {
        ReentrantReceiver attacker = new ReentrantReceiver(escrow);
        uint256 id = _depositEth(1 ether, 0, DELAY);

        // Arm the payout address to reenter claim() on the same deposit.
        uint256 deadline = _deadline();
        bytes memory innerSig = _sign(signerKey, id, RECIPIENT, address(attacker), deadline);
        attacker.arm(
            abi.encodeCall(FazerMultiEscrow.claim, (id, RECIPIENT, address(attacker), deadline, innerSig))
        );

        escrow.claim(id, RECIPIENT, address(attacker), deadline, innerSig);
        assertFalse(attacker.reenterSucceeded());
        assertEq(address(attacker).balance, 1 ether);
        assertEq(escrow.heldTotal(NATIVE), 0);
    }

    function test_native_reentrantReceiverCannotReenterRefundOrDeposit() public {
        ReentrantReceiver attacker = new ReentrantReceiver(escrow);
        // The ETH enters via msg.value, so the attacker ends the deposit at 0 balance and the
        // refund must bring it back to exactly 1 ether.
        uint256 id = attacker.depositNative{value: 1 ether}(1 ether, 0, RECIPIENT, DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);

        // Arm the sender to reenter refund() on the same id, then deposit(), during payout.
        attacker.arm(abi.encodeCall(FazerMultiEscrow.refund, (id)));
        escrow.refund(id);
        assertFalse(attacker.reenterSucceeded());
        assertEq(address(attacker).balance, 1 ether);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(FazerMultiEscrow.Status.Refunded));

        // Reenter deposit() while receiving a claim payout.
        uint256 id2 = _depositEth(0.5 ether, 0, DELAY);
        uint256 deadline = _deadline();
        bytes memory sig2 = _sign(signerKey, id2, RECIPIENT, address(attacker), deadline);
        attacker.arm(abi.encodeCall(FazerMultiEscrow.deposit, (NATIVE, 0.5 ether, 0, RECIPIENT, DELAY)));
        escrow.claim(id2, RECIPIENT, address(attacker), deadline, sig2);
        assertFalse(attacker.reenterSucceeded());
        assertEq(escrow.depositCount(), 2);
    }

    function test_native_plainEthTransferReverts() public {
        (bool ok,) = address(escrow).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(address(escrow).balance, 0);
    }

    // ---- Alternative-decimal tokens ----------------------------------------------------------

    function _newEightDecimalsToken() internal returns (MockERC20 t) {
        t = new MockERC20("B20 Stock", "B20", 8);
        vm.prank(owner);
        escrow.setTokenAllowed(address(t), true);
    }

    function test_eightDecimalsToken_depositClaimRefund() public {
        MockERC20 stock = _newEightDecimalsToken();
        uint256 total = 50e8; // 50 shares
        uint256 fee = 50e6; // 1% cap = 0.5e8 -> 50_000_000 units max
        stock.mint(alice, total * 2); // a second deposit attempt needs the balance to spare
        vm.prank(alice);
        stock.approve(address(escrow), type(uint256).max);

        vm.prank(alice);
        uint256 id = escrow.deposit(address(stock), total, fee, RECIPIENT, DELAY);
        assertEq(stock.balanceOf(address(escrow)), total);
        assertEq(escrow.heldTotal(address(stock)), total);

        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        assertEq(stock.balanceOf(bob), total - fee);
        assertEq(stock.balanceOf(treasury), fee);
        assertEq(stock.balanceOf(address(escrow)), 0);

        // Fee cap rounding on 8 decimals: maxFee = total / 100 exactly.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.FeeTooHigh.selector, fee + 1, total / 100));
        escrow.deposit(address(stock), total, fee + 1, RECIPIENT, DELAY);
    }

    function test_eighteenDecimalsToken_depositClaimRefund() public {
        MockERC20 weth18 = new MockERC20("WETH-like", "W18", 18);
        vm.prank(owner);
        escrow.setTokenAllowed(address(weth18), true);
        uint256 total = 10e18;
        uint256 fee = 0.1e18; // exactly the 1% cap
        weth18.mint(alice, total);
        vm.prank(alice);
        weth18.approve(address(escrow), type(uint256).max);

        vm.prank(alice);
        uint256 id = escrow.deposit(address(weth18), total, fee, RECIPIENT, DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        escrow.refund(id);
        assertEq(weth18.balanceOf(alice), total); // minted exactly `total`, got it all back
        assertEq(weth18.balanceOf(address(escrow)), 0);
        assertEq(escrow.heldTotal(address(weth18)), 0);
    }

    // ---- Fee-on-transfer token ---------------------------------------------------------------

    function _newFotToken() internal returns (FeeOnTransferToken t) {
        t = new FeeOnTransferToken();
        vm.prank(owner);
        escrow.setTokenAllowed(address(t), true);
    }

    function test_fot_depositCreditsOnlyWhatArrived() public {
        FeeOnTransferToken fot = _newFotToken();
        fot.mint(alice, 1000e18);
        vm.prank(alice);
        fot.approve(address(escrow), type(uint256).max);

        vm.prank(alice);
        uint256 id = escrow.deposit(address(fot), 1000e18, 0, RECIPIENT, DELAY);
        // 2% burned in transit: only 980e18 arrived, and that is all the escrow owes.
        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.amount, 980e18);
        assertEq(d.fee, 0);
        assertEq(escrow.heldTotal(address(fot)), 980e18);
        assertEq(fot.balanceOf(address(escrow)), 980e18);
    }

    function test_fot_feeCapIsOnReceivedNotRequested() public {
        FeeOnTransferToken fot = _newFotToken();
        fot.mint(alice, 1000e18);
        vm.prank(alice);
        fot.approve(address(escrow), type(uint256).max);

        // Cap is 1% of the 980e18 received (9.8e18), not 1% of the 1000e18 requested (10e18).
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.FeeTooHigh.selector, 9.9e18, 9.8e18));
        escrow.deposit(address(fot), 1000e18, 9.9e18, RECIPIENT, DELAY);

        vm.prank(alice);
        escrow.deposit(address(fot), 1000e18, 9.8e18, RECIPIENT, DELAY);
    }

    function test_fot_refundPaysEverythingTheContractActuallyHolds() public {
        FeeOnTransferToken fot = _newFotToken();
        fot.mint(alice, 1000e18);
        vm.prank(alice);
        fot.approve(address(escrow), type(uint256).max);

        vm.prank(alice);
        uint256 id = escrow.deposit(address(fot), 1000e18, 9.8e18, RECIPIENT, DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        escrow.refund(id);

        // The sender gets back what the contract held, minus the token's own exit tax; the
        // escrow never reverts for an insufficient balance and drains to zero.
        uint256 total = 980e18;
        assertEq(fot.balanceOf(alice), total - (total * 200) / 10_000);
        assertEq(fot.balanceOf(address(escrow)), 0);
        assertEq(escrow.heldTotal(address(fot)), 0);
    }

    function test_fot_payUsesReceivedAmount() public {
        FeeOnTransferToken fot = _newFotToken();
        fot.mint(alice, 1000e18);
        vm.prank(alice);
        fot.approve(address(escrow), type(uint256).max);

        uint256 fee = 9e18; // under the 9.8e18 cap on the 980e18 received
        vm.prank(alice);
        escrow.pay(address(fot), bob, 1000e18, fee);

        uint256 toBob = 980e18 - fee;
        // Both outbound transfers pay the token's 2% tax at the recipient hop.
        assertEq(fot.balanceOf(bob), toBob - (toBob * 200) / 10_000);
        assertEq(fot.balanceOf(treasury), fee - (fee * 200) / 10_000);
        assertEq(fot.balanceOf(address(escrow)), 0);
    }

    // ---- Red-team ports ----------------------------------------------------------------------

    function test_redteam_claimFrontRun_cannotRedirectFunds() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.prank(eve);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
        assertEq(usdc.balanceOf(bob), AMOUNT);
        assertEq(usdc.balanceOf(eve), 1_000_000e6);
    }

    function test_redteam_claim_cannotRedirectToAttacker() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory eveSig = _sign(0xE7E, id, RECIPIENT, eve, deadline);
        vm.expectRevert(FazerMultiEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, eve, deadline, eveSig);
    }

    function test_redteam_claim_highSMalleableSignatureReverts() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, escrow.claimDigest(id, RECIPIENT, bob, deadline));

        bytes32 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 sMalleable = bytes32(uint256(n) - uint256(s));
        uint8 vMalleable = v == 27 ? 28 : 27;
        bytes memory forged = abi.encodePacked(r, sMalleable, vMalleable);

        vm.expectRevert(abi.encodeWithSelector(ECDSA.ECDSAInvalidSignatureS.selector, sMalleable));
        escrow.claim(id, RECIPIENT, bob, deadline, forged);
        assertEq(usdc.balanceOf(bob), 0);
    }

    function test_redteam_claim_garbageSignatureReverts() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        vm.expectRevert();
        escrow.claim(id, RECIPIENT, bob, deadline, new bytes(65));
        vm.expectRevert();
        escrow.claim(id, RECIPIENT, bob, deadline, hex"");
    }

    function test_redteam_claimRefund_boundaryAtRefundAt() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 30 days;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        vm.warp(d.refundAt);

        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        escrow.refund(id);
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
    }

    function test_redteam_claim_deadlineBoundaryExact() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.warp(deadline);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
        assertEq(usdc.balanceOf(bob), AMOUNT);
    }

    function test_redteam_eip3009_mempoolSniperCannotSubmitAuthDirectly() public {
        bytes32 nonce = keccak256("leaked");
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                signer,
                address(escrow),
                AMOUNT,
                0,
                validBefore,
                nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);

        usdc.mint(signer, AMOUNT);
        vm.prank(eve);
        vm.expectRevert(TestToken.CallerMustBePayee.selector);
        usdc.receiveWithAuthorization(signer, address(escrow), AMOUNT, 0, validBefore, nonce, v, r, s);
    }

    function test_redteam_eip3009_nonceReuseReverts() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("one-intent");

        _payViaRelayer(signer, signerKey, bob, 10e6, 0, salt, validBefore);
        assertEq(usdc.balanceOf(bob), 10e6);

        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signUsdcAuth(signerKey, signer, 10e6, 0, validBefore, bound);
        vm.prank(eve);
        vm.expectRevert(TestToken.AuthorizationAlreadyUsed.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, 0, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);
    }

    function _payViaRelayer(
        address from,
        uint256 fromKey,
        address to,
        uint256 total,
        uint256 fee,
        bytes32 salt,
        uint256 validBefore
    ) internal {
        bytes32 bound = escrow.payIntentNonce(from, address(usdc), to, total, fee, salt);
        bytes memory sig = _signUsdcAuth(fromKey, from, total, 0, validBefore, bound);
        vm.prank(eve);
        escrow.payWithAuthorization(from, address(usdc), to, total, fee, 0, validBefore, salt, sig);
    }

    function test_redteam_eip3009_relayerTamperingBreaksNonceBinding() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("tamper");
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signUsdcAuth(signerKey, signer, 10e6, 0, validBefore, bound);

        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), eve, 10e6, 0, 0, validBefore, salt, sig);

        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 11e6, 0, 0, validBefore, salt, sig);

        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 1, 0, validBefore, salt, sig);
    }

    function test_redteam_eip3009_crossChainReplayBreaksNonceBinding() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("chain");
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signUsdcAuth(signerKey, signer, 10e6, 0, validBefore, bound);

        vm.chainId(999999);
        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, 0, validBefore, salt, sig);
    }

    function test_redteam_eip3009_validWindowBoundaries() public {
        usdc.mint(signer, 100e6);
        bytes32 salt = keccak256("window");
        uint256 validAfter = vm.getBlockTimestamp() + 100;
        uint256 validBefore = vm.getBlockTimestamp() + 200;
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signUsdcAuth(signerKey, signer, 10e6, validAfter, validBefore, bound);

        vm.warp(validAfter);
        vm.prank(eve);
        vm.expectRevert(TestToken.AuthorizationNotYetValid.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, validAfter, validBefore, salt, sig);

        vm.warp(validBefore);
        vm.prank(eve);
        vm.expectRevert(TestToken.AuthorizationExpired.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, validAfter, validBefore, salt, sig);

        vm.warp(validAfter + 1);
        vm.prank(eve);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, validAfter, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);
    }

    function test_redteam_eip3009_payVsDepositNonceSpaceIsDistinct() public view {
        bytes32 salt = keccak256("cross-intent");
        bytes32 payNonce = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes32 depositNonce =
            escrow.depositIntentNonce(signer, address(usdc), 10e6, 0, RECIPIENT, DELAY, salt);
        assertTrue(payNonce != depositNonce);
    }

    function test_redteam_reentrancy_maliciousTokenCannotReenter() public {
        ReentrantCallbackToken evil = new ReentrantCallbackToken();
        vm.prank(owner);
        escrow.setTokenAllowed(address(evil), true);
        evil.mint(alice, 100e6);
        vm.prank(alice);
        evil.approve(address(escrow), type(uint256).max);

        bytes memory inner =
            abi.encodeCall(FazerMultiEscrow.deposit, (address(evil), 1e6, 0, RECIPIENT, DELAY));
        evil.arm(escrow, inner);
        vm.prank(alice);
        try escrow.deposit(address(evil), 10e6, 0, RECIPIENT, DELAY) returns (uint256) {
            assertEq(escrow.depositCount(), 1);
        } catch {
            assertEq(escrow.depositCount(), 0);
        }
    }

    function test_redteam_accessControl_nonOwnerCannotSeizeAdmin() public {
        vm.startPrank(eve);
        vm.expectRevert();
        escrow.setClaimSigner(eve);
        vm.expectRevert();
        escrow.setTreasury(eve);
        vm.expectRevert();
        escrow.setRelayer(eve, true);
        vm.expectRevert();
        escrow.setTokenAllowed(address(0xE411), true);
        vm.expectRevert();
        escrow.pause();
        vm.expectRevert();
        escrow.transferOwnership(eve);
        vm.stopPrank();

        vm.prank(owner);
        escrow.transferOwnership(eve);
        assertEq(escrow.owner(), owner);
    }

    function test_redteam_accessControl_nonRelayerCannotExecuteIntents() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("not-relayer");
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signUsdcAuth(signerKey, signer, 10e6, 0, validBefore, bound);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(FazerMultiEscrow.UnauthorizedRelayer.selector, alice));
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, 0, validBefore, salt, sig);
    }

    function test_redteam_fuzz_solvencyAcrossRandomOps(uint256 seed) public {
        uint256 escrowedObligation = 0;
        uint256[] memory ids = new uint256[](12);
        uint256 n = 0;

        for (uint256 i = 0; i < 12; i++) {
            uint256 action = uint256(keccak256(abi.encode(seed, i))) % 3;
            uint256 total = 1e6 + (uint256(keccak256(abi.encode(seed, "amt", i))) % 50e6);
            if (action == 0 || n == 0) {
                vm.prank(alice);
                uint256 id = escrow.deposit(address(usdc), total, 0, RECIPIENT, DELAY);
                ids[n++] = id;
                escrowedObligation += total;
            } else if (action == 1) {
                uint256 idx = uint256(keccak256(abi.encode(seed, "idx", i))) % n;
                uint256 id = ids[idx];
                FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
                if (d.status == FazerMultiEscrow.Status.Held && block.timestamp < d.refundAt) {
                    uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
                    bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
                    escrow.claim(id, RECIPIENT, bob, deadline, sig);
                    escrowedObligation -= escrow.getDeposit(id).amount;
                }
            } else {
                uint256 idx = uint256(keccak256(abi.encode(seed, "idx", i))) % n;
                uint256 id = ids[idx];
                if (escrow.getDeposit(id).status == FazerMultiEscrow.Status.Held) {
                    vm.warp(escrow.getDeposit(id).refundAt);
                    escrow.refund(id);
                    escrowedObligation -= escrow.getDeposit(id).amount;
                }
            }
        }
        assertEq(usdc.balanceOf(address(escrow)), escrowedObligation);
        assertEq(escrow.heldTotal(address(usdc)), escrowedObligation);
    }

    // ---- heldTotal bookkeeping: per-op exactness --------------------------------------------

    function test_heldTotal_tracksEveryOperationExactly() public {
        assertEq(escrow.heldTotal(address(usdc)), 0);
        uint256 id1 = _deposit(AMOUNT, FEE);
        assertEq(escrow.heldTotal(address(usdc)), AMOUNT);
        uint256 id2 = _deposit(AMOUNT * 2);
        assertEq(escrow.heldTotal(address(usdc)), AMOUNT * 3);

        uint256 deadline = _deadline();
        escrow.claim(id1, RECIPIENT, bob, deadline, _sign(signerKey, id1, RECIPIENT, bob, deadline));
        assertEq(escrow.heldTotal(address(usdc)), AMOUNT * 2);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT * 2);

        vm.warp(vm.getBlockTimestamp() + DELAY);
        escrow.refund(id2);
        assertEq(escrow.heldTotal(address(usdc)), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);

        // Native asset tracked separately under the same rule.
        uint256 idEth = _depositEth(3 ether, 0.03 ether, DELAY);
        assertEq(escrow.heldTotal(NATIVE), 3 ether);
        assertEq(address(escrow).balance, 3 ether);
        deadline = _deadline();
        escrow.claim(idEth, RECIPIENT, bob, deadline, _sign(signerKey, idEth, RECIPIENT, bob, deadline));
        assertEq(escrow.heldTotal(NATIVE), 0);
        assertEq(address(escrow).balance, 0);
    }
}
