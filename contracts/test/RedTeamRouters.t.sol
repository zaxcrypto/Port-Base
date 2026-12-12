// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FazerBridgeRouter} from "../src/FazerBridgeRouter.sol";
import {FazerGaslessRouter} from "../src/FazerGaslessRouter.sol";
import {TestToken} from "./mocks/TestToken.sol";
import {MockTokenMessenger} from "./mocks/MockTokenMessenger.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";

/**
 * Red-team exploit and fuzz proofs for FazerBridgeRouter and FazerGaslessRouter: EIP-3009 nonce
 * reuse and cross-intent/cross-chain/cross-contract replay, validity-window boundaries, signature
 * malleability, relayer tampering, residue (skim) checks, fee-cap enforcement and access control.
 * Every test documents a vector that MUST stay blocked; see docs/red-team/dos.md.
 */
contract RedTeamRoutersTest is Test {
    TestToken internal usdc;
    MockTokenMessenger internal messenger;
    MockGatewayWallet internal gateway;
    FazerGaslessRouter internal router;
    FazerBridgeRouter internal bridgeRouter;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal relayer = makeAddr("relayer");
    address internal eve = makeAddr("eve");
    address internal bob = makeAddr("bob");

    uint256 internal userKey = 0xBEEF1234;
    address internal user;

    uint256 internal constant FEE_BPS = 5;
    uint256 internal constant FLAT_CAP = 2_000_000;
    uint32 internal constant DEST_DOMAIN = 26;
    bytes32 internal constant MINT_RECIPIENT = bytes32(uint256(0xCAFE));
    bytes internal constant HOOK = hex"63637470";

    function setUp() public {
        vm.warp(1_760_000_000);
        user = vm.addr(userKey);
        usdc = new TestToken();
        messenger = new MockTokenMessenger(IERC20(address(usdc)));
        gateway = new MockGatewayWallet();
        router = new FazerGaslessRouter(
            owner, address(usdc), address(messenger), address(gateway), treasury, FEE_BPS, FLAT_CAP, relayer
        );
        bridgeRouter =
            new FazerBridgeRouter(owner, address(usdc), address(messenger), treasury, FEE_BPS, FLAT_CAP);
        usdc.mint(user, 1_000_000_000);
        usdc.mint(eve, 1_000_000_000);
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

    function _transferParams(uint256 amount, uint256 fee, bytes32 salt, uint256 validBefore)
        internal
        view
        returns (bytes32 bound, bytes memory sig)
    {
        bound = router.transferIntentNonce(user, bob, amount, fee, salt);
        sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, bound);
    }

    // ---- 1. EIP-3009 replay: the same authorization can never execute twice -------------------

    function test_redteam_transfer_nonceReuseReverts() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("once");
        (bytes32 bound, bytes memory sig) = _transferParams(10e6, 1e6, salt, validBefore);

        vm.prank(relayer);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);

        vm.prank(relayer);
        vm.expectRevert(TestToken.AuthorizationAlreadyUsed.selector);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);
        bound;
    }

    // ---- 2. Cross-intent confusion: a transfer auth cannot become a bridge or gateway burn ----

    function test_redteam_crossIntent_nonceSpacesAreDistinct() public {
        bytes32 salt = keccak256("same-salt");
        uint256 amount = 10e6;
        uint256 fee = 1e6;
        bytes32 tNonce = router.transferIntentNonce(user, bob, amount, fee, salt);
        bytes32 bNonce =
            router.bridgeIntentNonce(user, amount, fee, DEST_DOMAIN, MINT_RECIPIENT, 0, 1000, "", salt);
        bytes32 gNonce = router.gatewayDepositIntentNonce(user, amount, fee, salt);
        assertTrue(tNonce != bNonce);
        assertTrue(tNonce != gNonce);
        assertTrue(bNonce != gNonce);
    }

    function test_redteam_crossIntent_transferAuthCannotExecuteAsGatewayDeposit() public {
        // The user signs what they believe is a simple transfer. Even with identical amount+fee+salt,
        // the gateway deposit binds a different nonce, so the signature never verifies there.
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("confuse");
        (bytes32 bound, bytes memory sig) = _transferParams(10e6, 1e6, salt, validBefore);
        bound;

        vm.prank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.depositGatewayWithAuthorization(user, 10e6, 1e6, 0, validBefore, salt, sig);
    }

    // ---- 3. Cross-chain replay: chainId is inside every binding --------------------------------

    function test_redteam_crossChain_transferAuthFailsAfterChainIdChange() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("chainhop");
        (, bytes memory sig) = _transferParams(10e6, 1e6, salt, validBefore);

        vm.chainId(999999);
        vm.prank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, sig);
    }

    // ---- 4. Cross-contract replay: the same auth fails against a sister router ----------------

    function test_redteam_crossRouter_authBoundToOneRouterOnly() public {
        FazerGaslessRouter other = new FazerGaslessRouter(
            owner, address(usdc), address(messenger), address(gateway), treasury, FEE_BPS, FLAT_CAP, relayer
        );
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("sister");
        (, bytes memory sig) = _transferParams(10e6, 1e6, salt, validBefore);

        // `to` inside the token authorization is the first router, so the signature cannot even
        // be replayed through the second router (the payee check itself blocks it).
        vm.prank(relayer);
        vm.expectRevert();
        other.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, sig);
    }

    // ---- 5. Relayer tampering: any mutated parameter invalidates the signature -----------------

    function test_redteam_relayerTampering_bridgeFieldsBreakBinding() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("tamper-bridge");
        uint256 amount = 30e6;
        uint256 fee = 1e6;
        bytes32 bound =
            router.bridgeIntentNonce(user, amount, fee, DEST_DOMAIN, MINT_RECIPIENT, 1_300, 1000, HOOK, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, bound);

        FazerGaslessRouter.BridgeParams memory p = FazerGaslessRouter.BridgeParams({
            from: user,
            amount: amount,
            fee: fee,
            destinationDomain: DEST_DOMAIN,
            mintRecipient: MINT_RECIPIENT,
            maxFee: 1_300,
            minFinalityThreshold: 1000,
            hookData: HOOK,
            validAfter: 0,
            validBefore: validBefore,
            nonce: salt,
            authSignature: sig
        });

        // Redirect the mint to the relayer-controlled recipient.
        FazerGaslessRouter.BridgeParams memory evil1 = p;
        evil1.mintRecipient = bytes32(uint256(uint160(eve)));
        vm.prank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.bridgeWithAuthorization(evil1);

        // Inflate the fee.
        FazerGaslessRouter.BridgeParams memory evil2 = p;
        evil2.fee = fee + 1;
        vm.prank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.bridgeWithAuthorization(evil2);

        // Skim the amount down.
        FazerGaslessRouter.BridgeParams memory evil3 = p;
        evil3.amount = amount - 1;
        vm.prank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.bridgeWithAuthorization(evil3);

        // Swap the hook data (Circle Forwarding vs manual claim path).
        FazerGaslessRouter.BridgeParams memory evil4 = p;
        evil4.hookData = "";
        vm.prank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.bridgeWithAuthorization(evil4);
    }

    // ---- 6. validAfter / validBefore boundaries -------------------------------------------------

    function test_redteam_validityWindow_exactBoundaries() public {
        bytes32 salt = keccak256("window");
        uint256 validAfter = vm.getBlockTimestamp() + 50;
        uint256 validBefore = vm.getBlockTimestamp() + 200;
        bytes32 bound = router.transferIntentNonce(user, bob, 10e6, 1e6, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), 11e6, validAfter, validBefore, bound);

        vm.warp(validAfter);
        vm.prank(relayer);
        vm.expectRevert(TestToken.AuthorizationNotYetValid.selector);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, validAfter, validBefore, salt, sig);

        vm.warp(validBefore);
        vm.prank(relayer);
        vm.expectRevert(TestToken.AuthorizationExpired.selector);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, validAfter, validBefore, salt, sig);

        vm.warp(validAfter + 1);
        vm.prank(relayer);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, validAfter, validBefore, salt, sig);
        assertEq(usdc.balanceOf(bob), 10e6);
    }

    // ---- 7. Signature malleability on the EIP-3009 path -----------------------------------------

    function test_redteam_highSMalleableAuthReverts() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("malleable");
        bytes memory sig = _signAuth(
            userKey,
            user,
            address(router),
            11e6,
            0,
            validBefore,
            router.transferIntentNonce(user, bob, 10e6, 1e6, salt)
        );
        bytes memory forged = _malleableTwin(sig);

        vm.prank(relayer);
        vm.expectRevert(); // the token's ECDSA rejects high-s, so the forged twin never executes
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, forged);
        assertEq(usdc.balanceOf(bob), 0);
    }

    /// @dev The malleable counterpart of a 65-byte signature: s := n - s, v flipped.
    function _malleableTwin(bytes memory sig) internal pure returns (bytes memory) {
        bytes32 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        (bytes32 r, bytes32 s, uint8 v) = _splitSig(sig);
        return abi.encodePacked(r, bytes32(uint256(n) - uint256(s)), v == 27 ? uint8(28) : uint8(27));
    }

    // ---- 8. Mempool sniping: only the router may submit its own authorizations ------------------

    function test_redteam_mempoolSniper_cannotSubmitDirectlyToToken() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("snipe");
        bytes32 bound = router.transferIntentNonce(user, bob, 10e6, 1e6, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), 11e6, 0, validBefore, bound);
        (bytes32 r, bytes32 s, uint8 v) = _splitSig(sig);

        vm.prank(eve);
        vm.expectRevert(TestToken.CallerMustBePayee.selector);
        usdc.receiveWithAuthorization(user, address(router), 11e6, 0, validBefore, bound, v, r, s);
    }

    function _splitSig(bytes memory sig) internal pure returns (bytes32 r, bytes32 s, uint8 v) {
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }

    // ---- 9. Residue / skim checks: a burn or deposit that pulls less must revert the whole thing

    function test_redteam_residueCheck_shortPullRevertsAndSettlesNothing() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("shortpull");
        uint256 amount = 30e6;
        uint256 fee = 1e6;
        bytes32 bound =
            router.bridgeIntentNonce(user, amount, fee, DEST_DOMAIN, MINT_RECIPIENT, 1_300, 1000, HOOK, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, bound);

        // The messenger pulls less than `amount`: without the residue check the router would strand
        // user funds; with it the whole transaction reverts, including the token pull.
        messenger.setPullAmount(amount - 1);
        vm.prank(relayer);
        vm.expectRevert();
        router.bridgeWithAuthorization(
            FazerGaslessRouter.BridgeParams({
                from: user,
                amount: amount,
                fee: fee,
                destinationDomain: DEST_DOMAIN,
                mintRecipient: MINT_RECIPIENT,
                maxFee: 1_300,
                minFinalityThreshold: 1000,
                hookData: HOOK,
                validAfter: 0,
                validBefore: validBefore,
                nonce: salt,
                authSignature: sig
            })
        );
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_redteam_gateway_shortPullReverts() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("gwshort");
        uint256 amount = 10e6;
        uint256 fee = 1e6;
        bytes32 bound = router.gatewayDepositIntentNonce(user, amount, fee, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, bound);

        gateway.setPullOverride(amount - 1);
        vm.prank(relayer);
        vm.expectRevert();
        router.depositGatewayWithAuthorization(user, amount, fee, 0, validBefore, salt, sig);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    // ---- 10. Fee cap enforcement under fuzz ------------------------------------------------------

    function test_redteam_fuzz_feeCapEnforcedExactly(uint256 amount, uint256 fee) public {
        amount = bound(amount, 1, 900e6);
        fee = bound(fee, 0, 100e6);
        uint256 cap = (amount * FEE_BPS) / 10_000 + FLAT_CAP;
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256(abi.encode("fuzzfee", amount, fee));
        bytes32 boundNonce = router.transferIntentNonce(user, bob, amount, fee, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, boundNonce);
        vm.prank(relayer);
        if (fee > cap) {
            vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.FeeAboveCap.selector, fee, cap));
            router.transferWithAuthorizationFee(user, bob, amount, fee, 0, validBefore, salt, sig);
        } else {
            router.transferWithAuthorizationFee(user, bob, amount, fee, 0, validBefore, salt, sig);
        }
    }

    function test_redteam_ownerCannotExceedHardFeeCaps() public {
        vm.prank(owner);
        vm.expectRevert(FazerGaslessRouter.ConfigAboveHardMax.selector);
        router.setFeeBps(101);
        vm.prank(owner);
        vm.expectRevert(FazerGaslessRouter.ConfigAboveHardMax.selector);
        router.setFlatFeeCap(5_000_001);

        vm.prank(owner);
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        bridgeRouter.setFeeBps(101);
    }

    // ---- 11. Access control -----------------------------------------------------------------------

    function test_redteam_nonRelayerCannotExecuteGaslessIntents() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("gate");
        (, bytes memory sig) = _transferParams(10e6, 1e6, salt, validBefore);

        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.UnauthorizedRelayer.selector, eve));
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, sig);
    }

    function test_redteam_nonOwnerCannotSeizeRouterAdmin() public {
        vm.startPrank(eve);
        vm.expectRevert();
        router.setTreasury(eve);
        vm.expectRevert();
        router.setFeeBps(100);
        vm.expectRevert();
        router.setRelayer(eve, true);
        vm.expectRevert();
        router.pause();
        vm.expectRevert();
        router.rescue(address(usdc), eve, 1);
        vm.expectRevert();
        bridgeRouter.setTreasury(eve);
        vm.expectRevert();
        bridgeRouter.rescue(address(usdc), eve, 1);
        vm.stopPrank();
    }

    function test_redteam_pausedRouterRejectsEverything() public {
        vm.prank(owner);
        router.pause();
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("paused");
        (, bytes memory sig) = _transferParams(10e6, 1e6, salt, validBefore);
        vm.prank(relayer);
        vm.expectRevert();
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, sig);
    }

    // ---- 12. Router solvency invariant: the router never holds user funds at rest -----------------

    function test_redteam_fuzz_routerHoldsNothingAfterOperations(uint256 amount, uint256 fee) public {
        amount = bound(amount, 1, 100e6);
        uint256 cap = (amount * FEE_BPS) / 10_000 + FLAT_CAP;
        fee = bound(fee, 0, cap);
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256(abi.encode("solvency", amount, fee));
        bytes32 boundNonce = router.transferIntentNonce(user, bob, amount, fee, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, boundNonce);
        vm.prank(relayer);
        router.transferWithAuthorizationFee(user, bob, amount, fee, 0, validBefore, salt, sig);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    // ---- 13. v < 27 normalization cannot smuggle a different signer -------------------------------

    function test_redteam_vNormalizationAcceptsOnlyTheRealSigner() public {
        uint256 validBefore = vm.getBlockTimestamp() + 15 minutes;
        bytes32 salt = keccak256("vnorm");
        bytes32 bound = router.transferIntentNonce(user, bob, 10e6, 1e6, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), 11e6, 0, validBefore, bound);
        // v as 0/1 instead of 27/28: same signer, executes fine (the router normalizes).
        bytes memory normalized = bytes(sig);
        normalized[64] = bytes1(uint8(uint8(sig[64]) - 27));
        vm.prank(relayer);
        router.transferWithAuthorizationFee(user, bob, 10e6, 1e6, 0, validBefore, salt, normalized);
        assertEq(usdc.balanceOf(bob), 10e6);
    }
}
