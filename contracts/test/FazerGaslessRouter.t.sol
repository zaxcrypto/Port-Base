// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {FazerGaslessRouter} from "../src/FazerGaslessRouter.sol";
import {TestToken} from "./mocks/TestToken.sol";
import {MockTokenMessenger} from "./mocks/MockTokenMessenger.sol";
import {MockGatewayWallet} from "./mocks/MockGatewayWallet.sol";

contract FazerGaslessRouterTest is Test {
    TestToken internal usdc;
    MockTokenMessenger internal messenger;
    MockGatewayWallet internal gateway;
    FazerGaslessRouter internal router;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal relayer = makeAddr("relayer");
    address internal recipient = makeAddr("recipient");

    uint256 internal userKey = 0xBEEF1234;
    address internal user;

    uint256 internal constant FEE_BPS = 5; // 0.05%
    uint256 internal constant FLAT_CAP = 2_000_000; // 2 USDC
    uint32 internal constant DEST_DOMAIN = 26;
    bytes32 internal constant MINT_RECIPIENT = bytes32(uint256(0xCAFE));
    bytes internal constant HOOK = hex"636374702d666f7277617264000000000000000000000000000000000000000000";

    function setUp() public {
        vm.warp(1_760_000_000);
        user = vm.addr(userKey);
        usdc = new TestToken();
        messenger = new MockTokenMessenger(IERC20(address(usdc)));
        gateway = new MockGatewayWallet();
        router = new FazerGaslessRouter(
            owner, address(usdc), address(messenger), address(gateway), treasury, FEE_BPS, FLAT_CAP, relayer
        );
        usdc.mint(user, 1_000_000_000); // 1,000 USDC, 0 native gas on user EOA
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

    function test_bridgeWithAuthorization_executesWithZeroUserAllowanceOrGas() public {
        uint256 netBurn = 39_998_000;
        uint256 fee = 2_000; // 40 USDC total on Monad -> Arc
        bytes32 nonce = keccak256("bridge-1");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = router.bridgeIntentNonce(
            user, netBurn, fee, DEST_DOMAIN, MINT_RECIPIENT, 1_300, 1000, HOOK, nonce
        );
        bytes memory sig =
            _signAuth(userKey, user, address(router), netBurn + fee, 0, validBefore, boundNonce);

        assertEq(usdc.allowance(user, address(router)), 0);

        vm.expectEmit(address(router));
        emit FazerGaslessRouter.Bridged(user, netBurn, fee, DEST_DOMAIN, MINT_RECIPIENT, 1_300, 1000, true);

        vm.prank(relayer);
        router.bridgeWithAuthorization(
            FazerGaslessRouter.BridgeParams({
                from: user,
                amount: netBurn,
                fee: fee,
                destinationDomain: DEST_DOMAIN,
                mintRecipient: MINT_RECIPIENT,
                maxFee: 1_300,
                minFinalityThreshold: 1000,
                hookData: HOOK,
                validAfter: 0,
                validBefore: validBefore,
                nonce: nonce,
                authSignature: sig
            })
        );

        assertEq(usdc.balanceOf(user), 1_000_000_000 - 40_000_000);
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(address(messenger)), netBurn);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertTrue(messenger.usedHook());
        assertTrue(usdc.authorizationState(user, boundNonce));
        assertFalse(usdc.authorizationState(user, nonce));
    }

    function test_bridgeWithAuthorization_normalizesV0And1Signatures() public {
        uint256 netBurn = 10_000_000;
        uint256 fee = 5_000;
        bytes32 nonce = keccak256("bridge-v0");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce =
            router.bridgeIntentNonce(user, netBurn, fee, DEST_DOMAIN, MINT_RECIPIENT, 0, 2000, "", nonce);
        bytes memory sig =
            _signAuth(userKey, user, address(router), netBurn + fee, 0, validBefore, boundNonce);
        // Circle APIs sometimes return recovery id 0/1 instead of 27/28
        sig[64] = bytes1(uint8(sig[64]) - 27);

        vm.prank(relayer);
        router.bridgeWithAuthorization(
            FazerGaslessRouter.BridgeParams({
                from: user,
                amount: netBurn,
                fee: fee,
                destinationDomain: DEST_DOMAIN,
                mintRecipient: MINT_RECIPIENT,
                maxFee: 0,
                minFinalityThreshold: 2000,
                hookData: "",
                validAfter: 0,
                validBefore: validBefore,
                nonce: nonce,
                authSignature: sig
            })
        );
        assertEq(usdc.balanceOf(treasury), fee);
    }

    function test_bridgeWithAuthorization_blocksReplayAndFeeAboveCap() public {
        uint256 netBurn = 10_000_000;
        uint256 fee = 5_000;
        bytes32 nonce = keccak256("replay-test");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce =
            router.bridgeIntentNonce(user, netBurn, fee, DEST_DOMAIN, MINT_RECIPIENT, 0, 2000, "", nonce);
        bytes memory sig =
            _signAuth(userKey, user, address(router), netBurn + fee, 0, validBefore, boundNonce);

        FazerGaslessRouter.BridgeParams memory p = FazerGaslessRouter.BridgeParams({
            from: user,
            amount: netBurn,
            fee: fee,
            destinationDomain: DEST_DOMAIN,
            mintRecipient: MINT_RECIPIENT,
            maxFee: 0,
            minFinalityThreshold: 2000,
            hookData: "",
            validAfter: 0,
            validBefore: validBefore,
            nonce: nonce,
            authSignature: sig
        });

        vm.prank(relayer);
        router.bridgeWithAuthorization(p);

        // Replay with same nonce must revert - impossible to double-charge user
        vm.prank(relayer);
        vm.expectRevert(TestToken.AuthorizationAlreadyUsed.selector);
        router.bridgeWithAuthorization(p);

        // Fee above cap reverts before touching USDC
        uint256 cap = (netBurn * FEE_BPS) / 10_000 + FLAT_CAP;
        p.fee = cap + 1;
        p.nonce = keccak256("cap-test");
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.FeeAboveCap.selector, cap + 1, cap));
        router.bridgeWithAuthorization(p);
    }

    function test_transferWithAuthorizationFee_sendsPrincipalAndFeeAtomically() public {
        uint256 amount = 10_000_000;
        uint256 fee = 10_000; // $0.005 gas + $0.005 Fazer fee
        bytes32 nonce = keccak256("send-1");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = router.transferIntentNonce(user, recipient, amount, fee, nonce);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, boundNonce);

        vm.expectEmit(address(router));
        emit FazerGaslessRouter.TransferredWithFee(user, recipient, amount, fee);

        vm.prank(relayer);
        router.transferWithAuthorizationFee(user, recipient, amount, fee, 0, validBefore, nonce, sig);

        assertEq(usdc.balanceOf(recipient), amount);
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(user), 1_000_000_000 - amount - fee);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    function test_depositGatewayWithAuthorization_creditsDepositorAndPaysFee() public {
        uint256 netDeposit = 24_992_000;
        uint256 gasFee = 8_000;
        bytes32 nonce = keccak256("gw-dep-1");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = router.gatewayDepositIntentNonce(user, netDeposit, gasFee, nonce);
        bytes memory sig =
            _signAuth(userKey, user, address(router), netDeposit + gasFee, 0, validBefore, boundNonce);

        vm.expectEmit(address(router));
        emit FazerGaslessRouter.GatewayDeposited(user, netDeposit, gasFee);

        vm.prank(relayer);
        router.depositGatewayWithAuthorization(user, netDeposit, gasFee, 0, validBefore, nonce, sig);

        assertEq(gateway.balances(address(usdc), user), netDeposit);
        assertEq(usdc.balanceOf(treasury), gasFee);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    function test_depositGatewayWithAuthorization_revertsOnChainWithoutGateway() public {
        FazerGaslessRouter noGatewayRouter = new FazerGaslessRouter(
            owner, address(usdc), address(messenger), address(0), treasury, FEE_BPS, FLAT_CAP, relayer
        );
        vm.prank(relayer);
        vm.expectRevert(FazerGaslessRouter.GatewayNotConfigured.selector);
        noGatewayRouter.depositGatewayWithAuthorization(
            user, 1_000_000, 0, 0, block.timestamp + 60, bytes32(0), new bytes(65)
        );
    }

    function test_pauseAndResidueProtection() public {
        gateway.setPullOverride(500_000);
        bytes32 nonce = keccak256("gw-partial");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = router.gatewayDepositIntentNonce(user, 1_000_000, 0, nonce);
        bytes memory sig = _signAuth(userKey, user, address(router), 1_000_000, 0, validBefore, boundNonce);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.ResidualBalance.selector, 500_000));
        router.depositGatewayWithAuthorization(user, 1_000_000, 0, 0, validBefore, nonce, sig);

        vm.prank(owner);
        router.pause();
        vm.prank(relayer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        router.depositGatewayWithAuthorization(user, 1_000_000, 0, 0, validBefore, nonce, sig);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        router.unpause();
    }

    function test_authorizationFunctions_revertForNonRelayer() public {
        address intruder = makeAddr("intruder");
        bytes memory sig = new bytes(65);
        uint256 validBefore = block.timestamp + 15 minutes;

        vm.startPrank(intruder);
        vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.UnauthorizedRelayer.selector, intruder));
        router.transferWithAuthorizationFee(
            user, recipient, 1_000_000, 0, 0, validBefore, keccak256("salt"), sig
        );
        vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.UnauthorizedRelayer.selector, intruder));
        router.depositGatewayWithAuthorization(user, 1_000_000, 0, 0, validBefore, keccak256("salt"), sig);
        vm.expectRevert(abi.encodeWithSelector(FazerGaslessRouter.UnauthorizedRelayer.selector, intruder));
        router.bridgeWithAuthorization(
            FazerGaslessRouter.BridgeParams({
                from: user,
                amount: 1_000_000,
                fee: 0,
                destinationDomain: DEST_DOMAIN,
                mintRecipient: MINT_RECIPIENT,
                maxFee: 0,
                minFinalityThreshold: 2000,
                hookData: "",
                validAfter: 0,
                validBefore: validBefore,
                nonce: keccak256("salt"),
                authSignature: sig
            })
        );
        vm.stopPrank();
    }

    function test_transferWithAuthorizationFee_rejectsAlteredRecipientAmountOrFee() public {
        uint256 amount = 10_000_000;
        uint256 fee = 10_000;
        bytes32 salt = keccak256("front-run-salt");
        uint256 validBefore = block.timestamp + 15 minutes;
        bytes32 boundNonce = router.transferIntentNonce(user, recipient, amount, fee, salt);
        bytes memory sig = _signAuth(userKey, user, address(router), amount + fee, 0, validBefore, boundNonce);

        vm.startPrank(relayer);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.transferWithAuthorizationFee(user, makeAddr("thief"), amount, fee, 0, validBefore, salt, sig);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.transferWithAuthorizationFee(user, recipient, amount + 1, fee, 0, validBefore, salt, sig);
        vm.expectRevert(TestToken.InvalidSignature.selector);
        router.transferWithAuthorizationFee(user, recipient, amount, fee + 1, 0, validBefore, salt, sig);
        vm.stopPrank();
    }

    function test_setRelayer_onlyOwnerAndZeroAddressRejected() public {
        address next = makeAddr("next-relayer");
        vm.prank(owner);
        router.setRelayer(next, true);
        assertTrue(router.isRelayer(next));

        vm.prank(owner);
        vm.expectRevert(FazerGaslessRouter.ZeroAddress.selector);
        router.setRelayer(address(0), true);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        router.setRelayer(makeAddr("other"), true);
    }
}
