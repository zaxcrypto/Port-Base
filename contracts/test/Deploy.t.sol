// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {DotsPayEscrow} from "../src/DotsPayEscrow.sol";

contract DeployTest is Test {
    Deploy internal script;
    address internal owner = makeAddr("owner");
    address internal signer = makeAddr("signer");
    address internal treasury = makeAddr("treasury");
    address internal token = makeAddr("token");

    function setUp() public {
        script = new Deploy();
    }

    function test_runReadsTheConfigurationFromTheEnvironment() public {
        vm.setEnv("ESCROW_OWNER", vm.toString(owner));
        vm.setEnv("CLAIM_SIGNER", vm.toString(signer));
        vm.setEnv("TREASURY", vm.toString(treasury));
        vm.setEnv("ESCROW_TOKEN", vm.toString(token));
        DotsPayEscrow escrow = script.run();
        assertEq(escrow.owner(), owner);
        assertEq(escrow.claimSigner(), signer);
        assertEq(escrow.treasury(), treasury);
        assertTrue(escrow.isTokenAllowed(token));
        assertEq(escrow.depositCount(), 0);
    }

    function test_deploysOnArcTestnet() public {
        vm.chainId(5042002);
        assertEq(script.deploy(owner, signer, token, treasury).owner(), owner);
    }

    function test_refusesAnyOtherChain() public {
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(Deploy.WrongChain.selector, 1));
        script.deploy(owner, signer, token, treasury);
    }

    function test_refusesAZeroTreasury() public {
        vm.expectRevert(DotsPayEscrow.ZeroAddress.selector);
        script.deploy(owner, signer, token, address(0));
    }

    function test_refusesAZeroClaimSigner() public {
        vm.expectRevert(DotsPayEscrow.ZeroAddress.selector);
        script.deploy(owner, address(0), token, treasury);
    }
}
