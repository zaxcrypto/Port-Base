// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FazerMultiEscrow} from "../src/FazerMultiEscrow.sol";

/// Deploys FazerMultiEscrow (multi-asset escrow) to Base mainnet, Base Sepolia or Arc testnet.
///   forge script script/DeployMulti.s.sol --rpc-url base --broadcast --account <keystore-name>
/// Env: ESCROW_OWNER, CLAIM_SIGNER, TREASURY, optional RELAYER, optional TOKENS (comma-separated
/// ERC-20 addresses). Native ETH (address(0)) is always appended to the allow-list.
contract DeployMulti is Script {
    uint256 internal constant BASE = 8453;
    uint256 internal constant BASE_SEPOLIA = 84532;
    uint256 internal constant ARC_TESTNET = 5042002;
    /// Foundry's local chain, for tests and dry runs.
    uint256 internal constant LOCAL = 31337;

    error WrongChain(uint256 chainId);

    function run() external returns (FazerMultiEscrow escrow) {
        escrow = deploy(
            vm.envAddress("ESCROW_OWNER"),
            vm.envAddress("CLAIM_SIGNER"),
            vm.envAddress("TREASURY"),
            vm.envOr("TOKENS", ",", new address[](0))
        );
    }

    function deploy(address owner, address signer, address treasury, address[] memory tokens)
        public
        returns (FazerMultiEscrow escrow)
    {
        // A mistyped RPC URL must not put the escrow on the wrong network.
        if (
            block.chainid != BASE && block.chainid != BASE_SEPOLIA && block.chainid != ARC_TESTNET
                && block.chainid != LOCAL
        ) {
            revert WrongChain(block.chainid);
        }

        // Native ETH is always allowed alongside whatever ERC-20s the deployer lists.
        address[] memory initial = new address[](tokens.length + 1);
        for (uint256 i = 0; i < tokens.length; i++) {
            initial[i] = tokens[i];
        }
        initial[tokens.length] = address(0);

        vm.startBroadcast();
        escrow = new FazerMultiEscrow(owner, signer, treasury, initial);
        address relayer = vm.envOr("RELAYER", address(0));
        if (relayer != address(0)) {
            escrow.setRelayer(relayer, true);
        }
        vm.stopBroadcast();

        console.log("FazerMultiEscrow deployed at", address(escrow));
        // The block the script ran against: at or before the one the deployment lands in, so indexing
        // from it never misses an event.
        console.log("Start block for ESCROW_DEPLOY_BLOCK:", block.number);
    }
}
