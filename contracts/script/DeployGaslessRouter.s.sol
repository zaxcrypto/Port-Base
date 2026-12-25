// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FazerGaslessRouter} from "../src/FazerGaslessRouter.sol";

/// Deploys FazerGaslessRouter with chain-guarded Circle CCTP V2 and Gateway Wallet defaults.
/// Env:
///   ROUTER_OWNER, ROUTER_USDC, ROUTER_TREASURY, ROUTER_RELAYER (defaults to ROUTER_OWNER),
///   optional ROUTER_TOKEN_MESSENGER, optional ROUTER_GATEWAY_WALLET (use address(0) if chain has no Gateway),
///   ROUTER_FEE_BPS (default 5 = 0.05%), ROUTER_FLAT_FEE_CAP (default 2_000_000 = 2 USDC).
contract DeployGaslessRouter is Script {
    address public constant TOKEN_MESSENGER_V2_MAINNET = 0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d;
    address public constant TOKEN_MESSENGER_V2_TESTNET = 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA;
    address public constant GATEWAY_WALLET_MAINNET = 0x7777777dcC4d5a8B6E418fD04D8997Ef110000Ee;
    address public constant GATEWAY_WALLET_TESTNET = 0x0077777d7EBA4688BDeF3E311b846F25870A19B9;

    uint256 public constant DEFAULT_FEE_BPS = 5;
    uint256 public constant DEFAULT_FLAT_FEE_CAP = 2_000_000;

    error UnsupportedChain(uint256 chainId);
    error NoContractCode(address target);

    function defaultEndpoints(uint256 chainId)
        public
        pure
        returns (address tokenMessenger, address gatewayWallet)
    {
        if (
            chainId == 8453 || chainId == 1 || chainId == 42161 || chainId == 10 || chainId == 137
                || chainId == 43114 || chainId == 59144
        ) {
            return (TOKEN_MESSENGER_V2_MAINNET, GATEWAY_WALLET_MAINNET);
        }
        if (
            chainId == 84532 || chainId == 11155111 || chainId == 421614 || chainId == 11155420
                || chainId == 80002 || chainId == 43113 || chainId == 5042002 || chainId == 31337
        ) {
            return (TOKEN_MESSENGER_V2_TESTNET, GATEWAY_WALLET_TESTNET);
        }
        revert UnsupportedChain(chainId);
    }

    function run() external returns (FazerGaslessRouter router) {
        (address defMessenger, address defGateway) = defaultEndpoints(block.chainid);
        address owner = vm.envAddress("ROUTER_OWNER");
        address usdc = vm.envAddress("ROUTER_USDC");
        address tokenMessenger = vm.envOr("ROUTER_TOKEN_MESSENGER", defMessenger);
        address gatewayWallet = vm.envOr("ROUTER_GATEWAY_WALLET", defGateway);
        if (block.chainid != 31337) {
            if (usdc.code.length == 0) revert NoContractCode(usdc);
            if (tokenMessenger.code.length == 0) revert NoContractCode(tokenMessenger);
            if (gatewayWallet != address(0) && gatewayWallet.code.length == 0) {
                revert NoContractCode(gatewayWallet);
            }
        }
        router = deploy(
            owner,
            usdc,
            tokenMessenger,
            gatewayWallet,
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
        defaultEndpoints(block.chainid);

        vm.startBroadcast();
        router = new FazerGaslessRouter(
            owner, usdc, tokenMessenger, gatewayWallet, treasury, feeBps, flatFeeCap, initialRelayer
        );
        vm.stopBroadcast();

        console.log("FazerGaslessRouter deployed at", address(router));
        console.log("TokenMessengerV2:", tokenMessenger);
        console.log("GatewayWallet:", gatewayWallet);
        console.log("Start block:", block.number);
    }
}
