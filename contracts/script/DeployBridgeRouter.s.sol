// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FazerBridgeRouter} from "../src/FazerBridgeRouter.sol";

/// Deploys FazerBridgeRouter with chain-guarded Circle CCTP V2 TokenMessengerV2 addresses.
/// Env:
///   DEPLOYER_PRIVATE_KEY (broadcast key), ROUTER_OWNER, ROUTER_TREASURY, ROUTER_USDC,
///   optional ROUTER_TOKEN_MESSENGER (override; required on local 31337 if non-default),
///   ROUTER_FEE_BPS (default 5 = 0.05%), ROUTER_FLAT_FEE_CAP (default 1_000_000 = 1 USDC).
///   forge script script/DeployBridgeRouter.s.sol --rpc-url base --broadcast
contract DeployBridgeRouter is Script {
    /// Circle CCTP V2 TokenMessengerV2 on EVM mainnets (Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, Linea).
    address public constant TOKEN_MESSENGER_V2_MAINNET = 0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d;
    /// Circle CCTP V2 TokenMessengerV2 on EVM testnets (Base Sepolia, Sepolia, Arc Testnet, etc.).
    address public constant TOKEN_MESSENGER_V2_TESTNET = 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA;

    uint256 public constant DEFAULT_FEE_BPS = 5;
    uint256 public constant DEFAULT_FLAT_FEE_CAP = 1_000_000;

    error UnsupportedChain(uint256 chainId);
    error NoContractCode(address target);

    function defaultTokenMessenger(uint256 chainId) public pure returns (address) {
        if (
            chainId == 8453 || chainId == 1 || chainId == 42161 || chainId == 10 || chainId == 137
                || chainId == 43114 || chainId == 59144
        ) {
            return TOKEN_MESSENGER_V2_MAINNET;
        }
        if (
            chainId == 84532 || chainId == 11155111 || chainId == 421614 || chainId == 11155420
                || chainId == 80002 || chainId == 43113 || chainId == 5042002 || chainId == 31337
        ) {
            return TOKEN_MESSENGER_V2_TESTNET;
        }
        revert UnsupportedChain(chainId);
    }

    function run() external returns (FazerBridgeRouter router) {
        address usdc = vm.envAddress("ROUTER_USDC");
        address messenger = vm.envOr("ROUTER_TOKEN_MESSENGER", defaultTokenMessenger(block.chainid));
        if (block.chainid != 31337) {
            if (usdc.code.length == 0) revert NoContractCode(usdc);
            if (messenger.code.length == 0) revert NoContractCode(messenger);
        }
        router = deploy(
            vm.envAddress("ROUTER_OWNER"),
            usdc,
            messenger,
            vm.envAddress("ROUTER_TREASURY"),
            vm.envOr("ROUTER_FEE_BPS", DEFAULT_FEE_BPS),
            vm.envOr("ROUTER_FLAT_FEE_CAP", DEFAULT_FLAT_FEE_CAP)
        );
    }

    function deploy(address owner, address usdc, address treasury, uint256 feeBps, uint256 flatFeeCap)
        public
        returns (FazerBridgeRouter router)
    {
        return deploy(owner, usdc, defaultTokenMessenger(block.chainid), treasury, feeBps, flatFeeCap);
    }

    function deploy(
        address owner,
        address usdc,
        address tokenMessenger,
        address treasury,
        uint256 feeBps,
        uint256 flatFeeCap
    ) public returns (FazerBridgeRouter router) {
        defaultTokenMessenger(block.chainid);

        vm.startBroadcast();
        router = new FazerBridgeRouter(owner, usdc, tokenMessenger, treasury, feeBps, flatFeeCap);
        vm.stopBroadcast();

        console.log("FazerBridgeRouter deployed at", address(router));
        console.log("TokenMessengerV2:", tokenMessenger);
        console.log("Start block:", block.number);
    }
}
