// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {DotsPayEscrow} from "../src/DotsPayEscrow.sol";
import {TestToken} from "./mocks/TestToken.sol";

/// @dev ERC20 that calls back into the escrow on transfer hooks, probing the reentrancy guard.
contract ReentrantCallbackToken is ERC20 {
    DotsPayEscrow public escrow;
    bytes public attack;
    bool public armed;

    constructor() ERC20("Evil", "EVIL") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function arm(DotsPayEscrow escrow_, bytes calldata attack_) external {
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
 * Red-team exploit and fuzz proofs for DotsPayEscrow: reentrancy, EIP-3009 nonce reuse,
 * cross-chain and cross-contract replay, signature malleability, boundary conditions on
 * validity windows, claim front-running and access control. Every test documents a vector
 * that MUST stay blocked; see docs/red-team/dos.md.
 */
contract RedTeamEscrowTest is Test {
    DotsPayEscrow internal escrow;
    TestToken internal usdc;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal eve = makeAddr("eve");
    address internal treasury = makeAddr("treasury");

    uint256 internal signerKey = 0xA11CE;
    address internal signer;

    bytes32 internal constant RECIPIENT = keccak256("x:12345:salt");
    uint256 internal constant AMOUNT = 25e6;
    uint256 internal constant DELAY = 7 days;

    function setUp() public {
        vm.warp(1_760_000_000);
        signer = vm.addr(signerKey);
        usdc = new TestToken();
        escrow = new DotsPayEscrow(owner, signer, address(usdc), treasury);
        vm.prank(owner);
        escrow.setRelayer(eve, true);

        usdc.mint(alice, 1_000_000e6);
        usdc.mint(eve, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(escrow), type(uint256).max);
        vm.prank(eve);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _deposit(uint256 total) internal returns (uint256 id) {
        vm.prank(alice);
        id = escrow.deposit(address(usdc), total, 0, RECIPIENT, DELAY);
    }

    function _sign(uint256 key, uint256 id, bytes32 recipient, address to, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, escrow.claimDigest(id, recipient, to, deadline));
        return abi.encodePacked(r, s, v);
    }

    function _signAuth(
        uint256 pk,
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce
    ) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(), from, to, value, validAfter, validBefore, nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ---- 1. Claim front-running: the interceptor gains nothing --------------------------------

    function test_redteam_claimFrontRun_cannotRedirectFunds() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        // Eve sees the signed claim in the mempool and submits it first, even paying the gas.
        vm.prank(eve);
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        // Funds went to bob (bound in the signature), never to eve.
        assertEq(usdc.balanceOf(bob), AMOUNT);
        assertEq(usdc.balanceOf(eve), 1_000_000e6);
    }

    function test_redteam_claim_cannotRedirectToAttacker() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        // eve re-signs or tampering `to` does not verify: only the claim signer's key counts.
        bytes memory eveSig = _sign(0xE7E, id, RECIPIENT, eve, deadline);
        vm.expectRevert(DotsPayEscrow.InvalidSigner.selector);
        escrow.claim(id, RECIPIENT, eve, deadline, eveSig);
    }

    // ---- 2. Signature malleability: high-s counterpart of a valid claim must revert ----------

    function test_redteam_claim_highSMalleableSignatureReverts() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, escrow.claimDigest(id, RECIPIENT, bob, deadline));

        // Forge the malleable counterpart (v flipped, s = n - s).
        bytes32 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 sMalleable = bytes32(uint256(n) - uint256(s));
        uint8 vMalleable = v == 27 ? 28 : 27;
        bytes memory forged = abi.encodePacked(r, sMalleable, vMalleable);

        vm.expectRevert(); // OZ ECDSA rejects high-s (ECDSAInvalidSignatureS) or InvalidSigner
        escrow.claim(id, RECIPIENT, bob, deadline, forged);
        assertEq(usdc.balanceOf(bob), 0);
    }

    function test_redteam_claim_garbageSignatureReverts() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        vm.expectRevert();
        escrow.claim(id, RECIPIENT, bob, deadline, new bytes(65));
        vm.expectRevert();
        escrow.claim(id, RECIPIENT, bob, deadline, hex"");
    }

    // ---- 3. Claim/refund boundary race: at refundAt exactly, claims die and refunds live -----

    function test_redteam_claimRefund_boundaryAtRefundAt() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 30 days;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);

        DotsPayEscrow.Deposit memory d = escrow.getDeposit(id);
        vm.warp(d.refundAt);

        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimWindowClosed.selector, id));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);

        escrow.refund(id);
        assertEq(usdc.balanceOf(alice), 1_000_000e6);
    }

    function test_redteam_claim_deadlineBoundaryExact() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.warp(deadline);
        // At exactly `deadline` the claim is still valid (revert is strictly `>`).
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
        assertEq(usdc.balanceOf(bob), AMOUNT);
    }

    function test_redteam_claim_oneSecondAfterDeadlineReverts() public {
        uint256 id = _deposit(AMOUNT);
        uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
        vm.warp(deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.ClaimExpired.selector, deadline));
        escrow.claim(id, RECIPIENT, bob, deadline, sig);
    }

    // ---- 4. EIP-3009: mempool sniping is impossible because the payee must be the caller -----

    function test_redteam_eip3009_mempoolSniperCannotSubmitAuthDirectly() public {
        // A leaked receiveWithAuthorization cannot be submitted by anyone but the escrow itself:
        // FiatToken reverts unless msg.sender == to.
        bytes32 nonce = keccak256("leaked");
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes memory sig = _signAuth(0xA11CE, signer, address(escrow), AMOUNT, 0, validBefore, nonce);
        (bytes32 r, bytes32 s, uint8 v) = _splitSig(sig);

        usdc.mint(signer, AMOUNT);
        vm.prank(eve);
        vm.expectRevert(TestToken.CallerMustBePayee.selector);
        usdc.receiveWithAuthorization(signer, address(escrow), AMOUNT, 0, validBefore, nonce, v, r, s);
    }

    function _splitSig(bytes memory sig) internal pure returns (bytes32 r, bytes32 s, uint8 v) {
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }

    // ---- 5. EIP-3009 nonce reuse, tampering and cross-intent confusion ------------------------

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
        bytes memory sig = _signAuth(fromKey, from, address(escrow), total, 0, validBefore, bound);
        vm.prank(eve);
        escrow.payWithAuthorization(from, address(usdc), to, total, fee, 0, validBefore, salt, sig);
    }

    function test_redteam_eip3009_nonceReuseReverts() public {
        uint256 signerBal = 100e6;
        usdc.mint(signer, signerBal);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("one-intent");

        _payViaRelayer(signer, signerKey, bob, 10e6, 0, salt, validBefore);
        assertEq(usdc.balanceOf(bob), 10e6);

        // Replay the exact same authorization: the token has burned the nonce.
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signAuth(signerKey, signer, address(escrow), 10e6, 0, validBefore, bound);
        vm.prank(eve);
        vm.expectRevert(TestToken.AuthorizationAlreadyUsed.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, 0, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);
    }

    function test_redteam_eip3009_relayerTamperingBreaksNonceBinding() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("tamper");
        // User signs a 10 USDC payment to bob.
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signAuth(signerKey, signer, address(escrow), 10e6, 0, validBefore, bound);

        // The relayer redirects the payment to itself: the bound nonce no longer matches.
        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), eve, 10e6, 0, 0, validBefore, salt, sig);

        // The relayer inflates the amount: same failure.
        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 11e6, 0, 0, validBefore, salt, sig);

        // The relayer inflates the fee: same failure.
        vm.prank(eve);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 1, 0, validBefore, salt, sig);
    }

    function test_redteam_eip3009_crossChainReplayBreaksNonceBinding() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("chain");
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signAuth(signerKey, signer, address(escrow), 10e6, 0, validBefore, bound);

        // The same contract deployed on another chain (chainId is inside the binding).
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
        bytes memory sig = _signAuth(signerKey, signer, address(escrow), 10e6, validAfter, validBefore, bound);

        // At exactly validAfter the authorization is not yet valid (strictly-greater rule).
        vm.warp(validAfter);
        vm.prank(eve);
        vm.expectRevert(TestToken.AuthorizationNotYetValid.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, validAfter, validBefore, salt, sig);

        // At exactly validBefore it has expired.
        vm.warp(validBefore);
        vm.prank(eve);
        vm.expectRevert(TestToken.AuthorizationExpired.selector);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, validAfter, validBefore, salt, sig);

        // Inside the window it executes exactly once.
        vm.warp(validAfter + 1);
        vm.prank(eve);
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, validAfter, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);
    }

    function test_redteam_eip3009_payVsDepositNonceSpaceIsDistinct() public {
        // Identical numeric parameters must never collide across intent types: the typehash differs.
        bytes32 salt = keccak256("cross-intent");
        bytes32 payNonce = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes32 depositNonce =
            escrow.depositIntentNonce(signer, address(usdc), 10e6, 0, RECIPIENT, DELAY, salt);
        assertTrue(payNonce != depositNonce);
    }

    // ---- 6. Reentrancy: a token with callbacks cannot reenter deposit/claim/refund -----------

    function test_redteam_reentrancy_maliciousTokenCannotReenter() public {
        ReentrantCallbackToken evil = new ReentrantCallbackToken();
        vm.prank(owner);
        escrow.setTokenAllowed(address(evil), true);
        evil.mint(alice, 100e6);
        vm.prank(alice);
        evil.approve(address(escrow), type(uint256).max);

        // Arm the token to reenter deposit() mid-transfer: the guard must hold (the inner call
        // reverts inside the token hook, and the outer deposit itself completes or reverts either
        // way with correct accounting - what matters is no double-counted deposit).
        bytes memory inner = abi.encodeCall(DotsPayEscrow.deposit, (address(evil), 1e6, 0, RECIPIENT, DELAY));
        evil.arm(escrow, inner);
        vm.prank(alice);
        try escrow.deposit(address(evil), 10e6, 0, RECIPIENT, DELAY) returns (uint256) {
            // If the outer call succeeded, exactly one deposit exists and the inner reentrant
            // attempt did not create a second one.
            assertEq(escrow.depositCount(), 1);
        } catch {
            // A wholesale revert is also safe: nothing was deposited.
            assertEq(escrow.depositCount(), 0);
        }
    }

    // ---- 7. Access control: no outsider moves owner levers ------------------------------------

    function test_redteam_accessControl_nonOwnerCannotSeizeAdmin() public {
        vm.startPrank(eve);
        vm.expectRevert();
        escrow.setClaimSigner(eve);
        vm.expectRevert();
        escrow.setTreasury(eve);
        vm.expectRevert();
        escrow.setRelayer(eve, true);
        vm.expectRevert();
        escrow.setTokenAllowed(address(evil2()), true);
        vm.expectRevert();
        escrow.pause();
        vm.expectRevert();
        escrow.transferOwnership(eve);
        vm.stopPrank();

        // Two-step ownership: a bare transferOwnership does nothing until accepted.
        vm.prank(owner);
        escrow.transferOwnership(eve);
        assertEq(escrow.owner(), owner);
    }

    function evil2() internal pure returns (address) {
        return address(0xE411);
    }

    function test_redteam_accessControl_nonRelayerCannotExecuteIntents() public {
        usdc.mint(signer, 100e6);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("not-relayer");
        bytes32 bound = escrow.payIntentNonce(signer, address(usdc), bob, 10e6, 0, salt);
        bytes memory sig = _signAuth(signerKey, signer, address(escrow), 10e6, 0, validBefore, bound);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.UnauthorizedRelayer.selector, alice));
        escrow.payWithAuthorization(signer, address(usdc), bob, 10e6, 0, 0, validBefore, salt, sig);
    }

    // ---- 8. Solvency invariant under fuzz: the escrow never owes more than it holds -----------

    function test_redteam_fuzz_solvencyAcrossRandomOps(uint256 seed) public {
        uint256 deposits = 0;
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
                deposits++;
            } else if (action == 1) {
                uint256 idx = uint256(keccak256(abi.encode(seed, "idx", i))) % n;
                uint256 id = ids[idx];
                DotsPayEscrow.Deposit memory d = escrow.getDeposit(id);
                if (d.status == DotsPayEscrow.Status.Held && block.timestamp < d.refundAt) {
                    uint256 deadline = vm.getBlockTimestamp() + 15 minutes;
                    bytes memory sig = _sign(signerKey, id, RECIPIENT, bob, deadline);
                    escrow.claim(id, RECIPIENT, bob, deadline, sig);
                    escrowedObligation -= escrow.getDeposit(id).amount;
                }
            } else {
                uint256 idx = uint256(keccak256(abi.encode(seed, "idx", i))) % n;
                uint256 id = ids[idx];
                if (escrow.getDeposit(id).status == DotsPayEscrow.Status.Held) {
                    vm.warp(escrow.getDeposit(id).refundAt);
                    escrow.refund(id);
                    escrowedObligation -= escrow.getDeposit(id).amount;
                }
            }
        }
        deposits;
        // Solvency: the escrow's balance covers every outstanding obligation, exactly.
        assertGe(usdc.balanceOf(address(escrow)), escrowedObligation);
        assertEq(usdc.balanceOf(address(escrow)), escrowedObligation);
    }

    // ---- 9. Fee edge cases: fee cannot exceed total in any path -------------------------------

    function test_redteam_fuzz_feeNeverExceedsCap(uint256 total, uint256 fee) public {
        total = bound(total, 1, 1_000_000e6);
        fee = bound(fee, 0, total * 2);
        uint256 maxFee = (total * escrow.MAX_FEE_BPS()) / 10_000;
        vm.prank(alice);
        if (fee > maxFee) {
            vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.FeeTooHigh.selector, fee, maxFee));
            escrow.deposit(address(usdc), total, fee, RECIPIENT, DELAY);
        } else {
            escrow.deposit(address(usdc), total, fee, RECIPIENT, DELAY);
        }
    }

    function test_redteam_deposit_plusFeeNeverOverdrawsBeyondTotal(uint256 total, uint256 fee) public {
        total = bound(total, 1, 1_000e6);
        uint256 maxFee = (total * escrow.MAX_FEE_BPS()) / 10_000;
        fee = bound(fee, 0, maxFee);
        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        escrow.deposit(address(usdc), total, fee, RECIPIENT, DELAY);
        // Exactly `total` left alice's wallet - never total + fee (the fee is inside the total).
        assertEq(aliceBefore - usdc.balanceOf(alice), total);
    }
}
