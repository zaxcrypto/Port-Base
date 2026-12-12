// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {DeployMulti} from "../script/DeployMulti.s.sol";
import {FazerMultiEscrow} from "../src/FazerMultiEscrow.sol";

contract DeployMultiTest is Test {
    DeployMulti internal script;
    address internal owner = makeAddr("owner");
    address internal signer = makeAddr("signer");
    address internal treasury = makeAddr("treasury");
    address internal token = makeAddr("token");
    address internal token2 = makeAddr("token2");

    function setUp() public {
        script = new DeployMulti();
    }

    function test_runReadsTheConfigurationFromTheEnvironment() public {
        vm.setEnv("ESCROW_OWNER", vm.toString(owner));
        vm.setEnv("CLAIM_SIGNER", vm.toString(signer));
        vm.setEnv("TREASURY", vm.toString(treasury));
        vm.setEnv("TOKENS", string.concat(vm.toString(token), ",", vm.toString(token2)));
        FazerMultiEscrow escrow = script.run();
        assertEq(escrow.owner(), owner);
        assertEq(escrow.claimSigner(), signer);
        assertEq(escrow.treasury(), treasury);
        assertTrue(escrow.isTokenAllowed(token));
        assertTrue(escrow.isTokenAllowed(token2));
        // Native ETH is always allowed, even with no TOKENS listed.
        assertTrue(escrow.isTokenAllowed(address(0)));
        assertEq(escrow.depositCount(), 0);
    }

    function test_runAlwaysAllowsNativeEth() public {
        vm.setEnv("ESCROW_OWNER", vm.toString(owner));
        vm.setEnv("CLAIM_SIGNER", vm.toString(signer));
        vm.setEnv("TREASURY", vm.toString(treasury));
        FazerMultiEscrow escrow = script.run();
        assertTrue(escrow.isTokenAllowed(address(0)));
    }

    function test_deploysOnAllowedChains() public {
        uint256[4] memory chains = [uint256(8453), 84532, 5042002, 31337];
        for (uint256 i; i < chains.length; i++) {
            vm.chainId(chains[i]);
            address[] memory tokens = new address[](1);
            tokens[0] = token;
            assertEq(script.deploy(owner, signer, treasury, tokens).owner(), owner);
        }
    }

    function test_refusesAnyOtherChain() public {
        vm.chainId(1);
        address[] memory tokens = new address[](0);
        vm.expectRevert(abi.encodeWithSelector(DeployMulti.WrongChain.selector, 1));
        script.deploy(owner, signer, treasury, tokens);
    }

    function test_refusesAZeroTreasury() public {
        address[] memory tokens = new address[](0);
        vm.expectRevert(FazerMultiEscrow.ZeroAddress.selector);
        script.deploy(owner, signer, address(0), tokens);
    }

    function test_refusesAZeroClaimSigner() public {
        address[] memory tokens = new address[](0);
        vm.expectRevert(FazerMultiEscrow.ZeroAddress.selector);
        script.deploy(owner, address(0), treasury, tokens);
    }
}
