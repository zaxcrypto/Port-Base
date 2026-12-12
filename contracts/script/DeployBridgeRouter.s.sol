// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FazerBridgeRouter} from "../src/FazerBridgeRouter.sol";

/// Deploys FazerBridgeRouter. Env:
///   DEPLOYER_PRIVATE_KEY (broadcast key), ROUTER_OWNER, ROUTER_TREASURY, ROUTER_USDC,
///   ROUTER_FEE_BPS (default 5 = 0.05%), ROUTER_FLAT_FEE_CAP (default 1_000_000 = 1 USDC).
/// TokenMessengerV2 is the same address on every CCTP V2 EVM chain.
///   forge script script/DeployBridgeRouter.s.sol --rpc-url <chain> --broadcast
contract DeployBridgeRouter is Script {
    /// Circle TokenMessengerV2 (testnet + mainnet deployments share this address).
    address internal constant TOKEN_MESSENGER_V2 = 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA;

    /// Fallbacks when ROUTER_FEE_BPS / ROUTER_FLAT_FEE_CAP are not set: 0.05% + 1 USDC flat cap,
    /// matching the backend's current platform-fee rule.
    uint256 public constant DEFAULT_FEE_BPS = 5;
    uint256 public constant DEFAULT_FLAT_FEE_CAP = 1_000_000;

    function run() external returns (FazerBridgeRouter router) {
        router = deploy(
            vm.envAddress("ROUTER_OWNER"),
            vm.envAddress("ROUTER_USDC"),
            vm.envAddress("ROUTER_TREASURY"),
            vm.envOr("ROUTER_FEE_BPS", DEFAULT_FEE_BPS),
            vm.envOr("ROUTER_FLAT_FEE_CAP", DEFAULT_FLAT_FEE_CAP)
        );
    }

    function deploy(address owner, address usdc, address treasury, uint256 feeBps, uint256 flatFeeCap)
        public
        returns (FazerBridgeRouter router)
    {
        vm.startBroadcast();
        router = new FazerBridgeRouter(owner, usdc, TOKEN_MESSENGER_V2, treasury, feeBps, flatFeeCap);
        vm.stopBroadcast();

        console.log("FazerBridgeRouter deployed at", address(router));
        console.log("Start block:", block.number);
    }
}
