// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {DeployBridgeRouter} from "../script/DeployBridgeRouter.s.sol";
import {DeployGaslessRouter} from "../script/DeployGaslessRouter.s.sol";

contract DeployScriptsTest is Test {
    function test_bridgeRouterDefaultsMatchChainId() public {
        DeployBridgeRouter script = new DeployBridgeRouter();
        assertEq(script.defaultTokenMessenger(8453), script.TOKEN_MESSENGER_V2_MAINNET());
        assertEq(script.defaultTokenMessenger(5042002), script.TOKEN_MESSENGER_V2_TESTNET());

        vm.expectRevert(abi.encodeWithSelector(DeployBridgeRouter.UnsupportedChain.selector, 999999));
        script.defaultTokenMessenger(999999);
    }

    function test_gaslessRouterDefaultsMatchChainId() public {
        DeployGaslessRouter script = new DeployGaslessRouter();
        (address mMain, address gMain) = script.defaultEndpoints(8453);
        assertEq(mMain, script.TOKEN_MESSENGER_V2_MAINNET());
        assertEq(gMain, script.GATEWAY_WALLET_MAINNET());

        (address mTest, address gTest) = script.defaultEndpoints(5042002);
        assertEq(mTest, script.TOKEN_MESSENGER_V2_TESTNET());
        assertEq(gTest, script.GATEWAY_WALLET_TESTNET());

        vm.expectRevert(abi.encodeWithSelector(DeployGaslessRouter.UnsupportedChain.selector, 999999));
        script.defaultEndpoints(999999);
    }
}
