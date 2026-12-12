// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {DotsPayEscrow} from "../src/DotsPayEscrow.sol";

/// Deploys DotsPayEscrow to Arc testnet.
///   forge script script/Deploy.s.sol --rpc-url arc_testnet --broadcast --account <keystore-name>
/// Put the printed address in ESCROW_ADDRESS and the block in ESCROW_DEPLOY_BLOCK (apps/web/.env.local).
contract Deploy is Script {
    /// USDC on Arc: the ERC-20 view (6 decimals) of the native gas token.
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    uint256 internal constant ARC_TESTNET = 5042002;
    /// Foundry's local chain, for tests and dry runs.
    uint256 internal constant LOCAL = 31337;

    error WrongChain(uint256 chainId);

    function run() external returns (DotsPayEscrow escrow) {
        escrow = deploy(
            vm.envAddress("ESCROW_OWNER"),
            vm.envAddress("CLAIM_SIGNER"),
            vm.envOr("ESCROW_TOKEN", ARC_USDC),
            vm.envAddress("TREASURY")
        );
    }

    function deploy(address owner, address signer, address token, address treasury)
        public
        returns (DotsPayEscrow escrow)
    {
        // A mistyped RPC URL must not put the escrow on the wrong network.
        if (block.chainid != ARC_TESTNET && block.chainid != LOCAL) revert WrongChain(block.chainid);

        vm.startBroadcast();
        escrow = new DotsPayEscrow(owner, signer, token, treasury);
        address relayer = vm.envOr("RELAYER", address(0));
        if (relayer != address(0)) {
            escrow.setRelayer(relayer, true);
        }
        vm.stopBroadcast();

        console.log("DotsPayEscrow deployed at", address(escrow));
        // The block the script ran against: at or before the one the deployment lands in, so indexing from it
        // never misses an event.
        console.log("Start block for ESCROW_DEPLOY_BLOCK:", block.number);
    }
}
