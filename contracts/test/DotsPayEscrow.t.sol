// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {DotsPayEscrow} from "../src/DotsPayEscrow.sol";
import {TestToken} from "./mocks/TestToken.sol";

contract DotsPayEscrowTest is Test {
    DotsPayEscrow internal escrow;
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
    uint256 internal constant DELAY = 7 days; // the app's default refund time

    function setUp() public {
        signer = vm.addr(signerKey);
        usdc = new TestToken();
        escrow = new DotsPayEscrow(owner, signer, address(usdc), treasury);
        vm.prank(owner);
        escrow.setRelayer(eve, true);

        usdc.mint(alice, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(escrow), type(uint256).max);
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
        DotsPayEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.sender, alice);
        assertEq(d.token, address(usdc));
        assertEq(d.amount, AMOUNT);
        assertEq(d.fee, 0);
        assertEq(d.recipient, RECIPIENT);
        assertEq(uint8(d.status), uint8(DotsPayEscrow.Status.Held));
        assertEq(d.refundAt, d.createdAt + DELAY);
    }

    function test_deposit_emitsEvent() public {
        vm.expectEmit(address(escrow));
        emit DotsPayEscrow.Deposited(
            1, alice, address(usdc), AMOUNT - FEE, FEE, RECIPIENT, vm.getBlockTimestamp() + DELAY
        );
        _deposit(AMOUNT, FEE);
    }

    function test_deposit_revertsForUnlistedToken() public {
        TestToken other = new TestToken();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.TokenNotAllowed.selector, address(other)));
        escrow.deposit(address(other), AMOUNT, 0, RECIPIENT, DELAY);
    }

    function test_deposit_revertsOnZeroAmount() public {
        vm.prank(alice);
        vm.expectRevert(DotsPayEscrow.ZeroAmount.selector);
        escrow.deposit(address(usdc), 0, 0, RECIPIENT, DELAY);
    }

    function test_deposit_revertsOnZeroRecipient() public {
        vm.prank(alice);
        vm.expectRevert(DotsPayEscrow.ZeroRecipient.selector);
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
        DotsPayEscrow.Deposit memory d = escrow.getDeposit(id);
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
            vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.RefundDelayOutOfRange.selector, delays[i]));
            escrow.deposit(address(usdc), AMOUNT, 0, RECIPIENT, delays[i]);
        }
    }

    function test_deposit_acceptsAFeeAtTheCap() public {
        _deposit(AMOUNT, AMOUNT / 100);
    }

    function test_deposit_revertsWhenTheFeeIsOverTheCap() public {
        uint256 fee = AMOUNT / 100 + 1;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.FeeTooHigh.selector, fee, AMOUNT / 100));
        escrow.deposit(address(usdc), AMOUNT, fee, RECIPIENT, DELAY);
    }

    // Claim

    function test_claim_paysDestination() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.expectEmit(address(escrow));
        emit DotsPayEscrow.Claimed(id, bob);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        assertEq(usdc.balanceOf(bob), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(DotsPayEscrow.Status.Claimed));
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
        assertEq(usdc.balanceOf(eve), 0);
    }

    function test_claim_revertsWithWrongSigner() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(0xB0B, id, RECIPIENT, bob, deadline);

        vm.expectRevert(DotsPayEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_revertsWhenDestinationChanged() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.expectRevert(DotsPayEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, eve, deadline, sig);
    }

    function test_claim_revertsForWrongRecipient() public {
        uint256 id = _deposit(AMOUNT);
        bytes32 other = keccak256("x:999:salt");
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, other, bob, deadline);

        vm.expectRevert(DotsPayEscrow.RecipientMismatch.selector);
        escrow.claim(id, other, bob, deadline, sig);
    }

    function test_claim_revertsAfterDeadline() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.warp(deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimExpired.selector, deadline));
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

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_cannotBeReplayed() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.NotHeld.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    function test_claim_signatureFailsOnAnotherChain() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        vm.chainId(5042); // Arc mainnet
        vm.expectRevert(DotsPayEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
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

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.NotHeld.selector, 42));
        escrow.claim(42, RECIPIENT, bob, deadline, sig);
    }

    // Refund

    function test_refund_revertsBeforeDelay() public {
        uint256 id = _deposit(AMOUNT);
        uint256 availableAt = vm.getBlockTimestamp() + DELAY;
        vm.warp(availableAt - 1);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.RefundTooEarly.selector, id, availableAt));
        escrow.refund(id);
    }

    function test_refund_returnsFundsToSender() public {
        uint256 id = _deposit(AMOUNT);
        uint256 before = usdc.balanceOf(alice);
        vm.warp(vm.getBlockTimestamp() + DELAY);

        vm.prank(eve); // a keeper, not the sender
        escrow.refund(id);

        assertEq(usdc.balanceOf(alice), before + AMOUNT);
        assertEq(usdc.balanceOf(eve), 0);
        assertEq(uint8(escrow.getDeposit(id).status), uint8(DotsPayEscrow.Status.Refunded));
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
        assertEq(uint8(escrow.getDeposit(id).status), uint8(DotsPayEscrow.Status.Refunded));
    }

    function test_refund_followsEachDepositsOwnDelay() public {
        uint256 soon = _deposit(AMOUNT, 0, 1 days);
        uint256 later = _deposit(AMOUNT, 0, 30 days);
        vm.warp(vm.getBlockTimestamp() + 1 days);

        escrow.refund(soon);
        vm.expectRevert(
            abi.encodeWithSelector(
                DotsPayEscrow.RefundTooEarly.selector, later, escrow.getDeposit(later).refundAt
            )
        );
        escrow.refund(later);
    }

    function test_refund_revertsAfterClaim() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        escrow.claim(id, RECIPIENT, bob, deadline, _sign(signerKey, id, RECIPIENT, bob, deadline));
        vm.warp(vm.getBlockTimestamp() + DELAY);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.NotHeld.selector, id));
        escrow.refund(id);
    }

    // Pay (recipient already on Dots)

    function test_pay_splitsBetweenRecipientAndTreasuryInOneTransaction() public {
        vm.expectEmit(address(escrow));
        emit DotsPayEscrow.Paid(alice, bob, address(usdc), AMOUNT - FEE, FEE);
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
            abi.encodeWithSelector(DotsPayEscrow.FeeTooHigh.selector, AMOUNT / 100 + 1, AMOUNT / 100)
        );
        escrow.pay(address(usdc), bob, AMOUNT, AMOUNT / 100 + 1);
    }

    function test_pay_rejectsBadInput() public {
        TestToken other = new TestToken();
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.TokenNotAllowed.selector, address(other)));
        escrow.pay(address(other), bob, AMOUNT, 0);
        vm.expectRevert(DotsPayEscrow.ZeroAmount.selector);
        escrow.pay(address(usdc), bob, 0, 0);
        vm.expectRevert(DotsPayEscrow.ZeroAddress.selector);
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

    function test_admin_rotatedSignerInvalidatesOldKey() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = _deadline();
        bytes memory oldSig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        uint256 newKey = 0xC0FFEE;
        vm.prank(owner);
        escrow.setClaimSigner(vm.addr(newKey));

        vm.expectRevert(DotsPayEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, bob, deadline, oldSig);

        escrow.claim(id, RECIPIENT, bob, deadline, _sign(newKey, id, RECIPIENT, bob, deadline));
        assertEq(usdc.balanceOf(bob), AMOUNT);
    }

    function test_admin_rejectsZeroSigner() public {
        vm.prank(owner);
        vm.expectRevert(DotsPayEscrow.ZeroAddress.selector);
        escrow.setClaimSigner(address(0));
    }

    function test_admin_rotatesTheTreasury() public {
        address next = makeAddr("next");
        vm.expectEmit(address(escrow));
        emit DotsPayEscrow.TreasuryUpdated(treasury, next);
        vm.prank(owner);
        escrow.setTreasury(next);
        assertEq(escrow.treasury(), next);

        vm.prank(owner);
        vm.expectRevert(DotsPayEscrow.ZeroAddress.selector);
        escrow.setTreasury(address(0));
    }

    // Shared vectors: apps/web/src/lib/escrow.test.ts asserts the same values with viem.

    function test_vectors_matchOffchainEncoding() public {
        bytes32 salt = 0x1111111111111111111111111111111111111111111111111111111111111111;
        bytes32 recipient = keccak256(abi.encodePacked("x", uint64(12345), salt));
        assertEq(recipient, 0xc54af165e0824f88b97943efd4de0235bebc2aa146daec869b6733b5bb076052);
        // A Farcaster account: the same layout under its own prefix, so a FID never collides with an X user ID.
        bytes32 farcaster = keccak256(abi.encodePacked("farcaster", uint64(12345), salt));
        assertEq(farcaster, 0x068e3ff0dc84cbeaed6d7e74e5eeda059ff84182040c9fafd347069dbd263195);
        // A GitHub account, by its numeric user ID.
        bytes32 github = keccak256(abi.encodePacked("github", uint64(12345), salt));
        assertEq(github, 0xa9b012765f38c3ce34f16fcfbab8669d32f83f7e7a6d414a34c201f3d3660f88);
        // A Discord account, by its user ID.
        bytes32 discord = keccak256(abi.encodePacked("discord", uint64(12345), salt));
        assertEq(discord, 0xf27ddd7f97c3429e98bd888b8043950b012d3e656183f6f48ed2e263bfb80766);
        // A Telegram account, by its user ID.
        bytes32 telegram = keccak256(abi.encodePacked("telegram", uint64(12345), salt));
        assertEq(telegram, 0x64e93445b4ad70701e665f6acc1c6e21ac8618baca541a92a2e66f31c1274ff9);
        // A Google email account, by its derived 63-bit canonical email ID.
        bytes32 google = keccak256(abi.encodePacked("google", uint64(12345), salt));
        assertEq(google, 0x053a68a2e02e5149568590ad8aa2f918491ee3b9ee2c84119e4cf42867781fac);

        address at = address(0xD075);
        deployCodeTo(
            "DotsPayEscrow.sol:DotsPayEscrow", abi.encode(owner, signer, address(usdc), treasury), at
        );
        assertEq(block.chainid, 31337);
        bytes32 digest = DotsPayEscrow(at).claimDigest(7, recipient, address(0xB0B), 1_800_000_000);
        assertEq(digest, 0x64ba18d3749f8ab663769361d2d0c658cf1eac16c58ddd4edccc09e7ad5a7a32);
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

    // EIP-3009 Gasless Social Payments (payWithAuthorization & depositWithAuthorization)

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

    function test_payWithAuthorization_executesWithoutAllowanceAndCoversTx51GasFee() public {
        uint256 senderPk = 0x5E4DE2;
        address sender = vm.addr(senderPk);
        // Exact 0.10 USDC balance - even with $0.004 Arc gas recovery (4% of $0.10), MAX_AUTH_GAS_FEE allows it!
        uint256 total = 100_000;
        uint256 gasFee = 4_000;
        usdc.mint(sender, total);
        assertEq(usdc.allowance(sender, address(escrow)), 0);

        vm.warp(1_760_000_000);
        bytes32 nonce = keccak256("arc-pay-51");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = escrow.payIntentNonce(sender, address(usdc), bob, total, gasFee, nonce);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, total, 0, validBefore, boundNonce);

        vm.expectEmit(address(escrow));
        emit DotsPayEscrow.Paid(sender, bob, address(usdc), total - gasFee, gasFee);

        vm.prank(eve); // Relayer submits on sender's behalf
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

        vm.warp(1_760_000_000);
        bytes32 nonce = keccak256("arc-dep-1");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce =
            escrow.depositIntentNonce(sender, address(usdc), AMOUNT, 0, RECIPIENT, DELAY, nonce);
        bytes memory authSig = _signUsdcAuth(senderPk, sender, AMOUNT, 0, validBefore, boundNonce);

        vm.prank(eve); // Relayer submits, NOT sender!
        uint256 id = escrow.depositWithAuthorization(
            sender, address(usdc), AMOUNT, 0, RECIPIENT, DELAY, 0, validBefore, nonce, authSig
        );

        DotsPayEscrow.Deposit memory d = escrow.getDeposit(id);
        assertEq(d.sender, sender);

        // Refund after expiry goes back to `sender`, NEVER to the relayer (`eve`)
        vm.warp(block.timestamp + DELAY + 1);
        escrow.refund(id);
        assertEq(usdc.balanceOf(sender), AMOUNT);
        assertEq(usdc.balanceOf(eve), 0);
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
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.UnauthorizedRelayer.selector, alice));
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
}
