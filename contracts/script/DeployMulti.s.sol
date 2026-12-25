// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {FazerMultiEscrow} from "../src/FazerMultiEscrow.sol";

/// Deploys FazerMultiEscrow (multi-asset escrow) to Base mainnet, Base Sepolia or Arc testnet.
///   forge script script/DeployMulti.s.sol --rpc-url base --broadcast --account <keystore-name>
/// Env: ESCROW_OWNER (may be a Safe), CLAIM_SIGNER, TREASURY, optional RELAYER, optional TOKENS
/// (comma-separated ERC-20 addresses; defaults to Base USDC on Base mainnet). Native ETH
/// (address(0)) is always appended to the allow-list.
contract DeployMulti is Script {
    uint256 internal constant BASE = 8453;
    uint256 internal constant BASE_SEPOLIA = 84532;
    uint256 internal constant ARC_TESTNET = 5042002;
    /// Foundry's local chain, for tests and dry runs.
    uint256 internal constant LOCAL = 31337;

    address public constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    error WrongChain(uint256 chainId);
    error NoContractCode(address token);

    function run() external returns (FazerMultiEscrow escrow) {
        address[] memory tokens = vm.envOr("TOKENS", ",", new address[](0));
        if (tokens.length == 0 && block.chainid == BASE) {
            tokens = new address[](1);
            tokens[0] = BASE_USDC;
        }
        if (block.chainid != LOCAL) {
            for (uint256 i = 0; i < tokens.length; i++) {
                if (tokens[i].code.length == 0) revert NoContractCode(tokens[i]);
            }
        }
        escrow = deploy(
            vm.envAddress("ESCROW_OWNER"), vm.envAddress("CLAIM_SIGNER"), vm.envAddress("TREASURY"), tokens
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

        // Default to Base USDC on Base mainnet when TOKENS is not explicitly provided.
        address[] memory effectiveTokens = tokens;
        if (effectiveTokens.length == 0 && block.chainid == BASE) {
            effectiveTokens = new address[](1);
            effectiveTokens[0] = BASE_USDC;
        }

        // Native ETH is always allowed alongside whatever ERC-20s the deployer lists.
        address[] memory initial = new address[](effectiveTokens.length + 1);
        for (uint256 i = 0; i < effectiveTokens.length; i++) {
            initial[i] = effectiveTokens[i];
        }
        initial[effectiveTokens.length] = address(0);

        address relayer = vm.envOr("RELAYER", address(0));

        vm.startBroadcast();
        // When wiring a relayer while ESCROW_OWNER is a Safe (not the broadcaster), deploy with
        // msg.sender as temporary owner, configure the relayer, then initiate Ownable2Step transfer
        // to the Safe so the broadcast never reverts on onlyOwner.
        bool handoffToSafe = relayer != address(0) && owner != msg.sender;
        address initialOwner = handoffToSafe ? msg.sender : owner;
        escrow = new FazerMultiEscrow(initialOwner, signer, treasury, initial);
        if (relayer != address(0)) {
            escrow.setRelayer(relayer, true);
        }
        if (handoffToSafe) {
            escrow.transferOwnership(owner);
        }
        vm.stopBroadcast();

        console.log("FazerMultiEscrow deployed at", address(escrow));
        console.log("Allowed token count (including native ETH):", initial.length);
        if (handoffToSafe) {
            console.log("Pending Safe owner (call acceptOwnership on Safe):", owner);
        }
        // The block the script ran against: at or before the one the deployment lands in, so indexing
        // from it never misses an event.
        console.log("Start block for ESCROW_DEPLOY_BLOCK:", block.number);
    }
}
