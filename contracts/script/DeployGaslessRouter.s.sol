// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FazerGaslessRouter} from "../src/FazerGaslessRouter.sol";

/// Deploys FazerGaslessRouter on any EVM chain.
/// Env:
///   ROUTER_OWNER, ROUTER_USDC, ROUTER_TREASURY, ROUTER_RELAYER (defaults to ROUTER_OWNER),
///   ROUTER_GATEWAY_WALLET (default 0x0077777d7EBA4688BDeF3E311b846F25870A19B9, or address(0) on Monad),
///   ROUTER_TOKEN_MESSENGER (default Circle CCTP V2 TokenMessenger 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA),
///   ROUTER_FEE_BPS (default 5 = 0.05%), ROUTER_FLAT_FEE_CAP (default 2_000_000 = 2 USDC).
contract DeployGaslessRouter is Script {
    address public constant DEFAULT_TOKEN_MESSENGER_V2 = 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA;
    address public constant DEFAULT_GATEWAY_WALLET_TESTNET = 0x0077777d7EBA4688BDeF3E311b846F25870A19B9;
    uint256 public constant DEFAULT_FEE_BPS = 5;
    uint256 public constant DEFAULT_FLAT_FEE_CAP = 2_000_000;

    function run() external returns (FazerGaslessRouter router) {
        address owner = vm.envAddress("ROUTER_OWNER");
        router = deploy(
            owner,
            vm.envAddress("ROUTER_USDC"),
            vm.envOr("ROUTER_TOKEN_MESSENGER", DEFAULT_TOKEN_MESSENGER_V2),
            vm.envOr("ROUTER_GATEWAY_WALLET", DEFAULT_GATEWAY_WALLET_TESTNET),
            vm.envAddress("ROUTER_TREASURY"),
            vm.envOr("ROUTER_FEE_BPS", DEFAULT_FEE_BPS),
            vm.envOr("ROUTER_FLAT_FEE_CAP", DEFAULT_FLAT_FEE_CAP),
            vm.envOr("ROUTER_RELAYER", owner)
        );
    }

    function deploy(
        address owner,
        address usdc,
        address tokenMessenger,
        address gatewayWallet,
        address treasury,
        uint256 feeBps,
        uint256 flatFeeCap,
        address initialRelayer
    ) public returns (FazerGaslessRouter router) {
        vm.startBroadcast();
        router = new FazerGaslessRouter(
            owner, usdc, tokenMessenger, gatewayWallet, treasury, feeBps, flatFeeCap, initialRelayer
        );
        vm.stopBroadcast();

        console.log("FazerGaslessRouter deployed at", address(router));
        console.log("Start block:", block.number);
    }
}
