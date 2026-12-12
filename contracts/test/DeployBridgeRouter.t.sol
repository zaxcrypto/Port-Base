// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {DeployBridgeRouter} from "../script/DeployBridgeRouter.s.sol";
import {FazerBridgeRouter} from "../src/FazerBridgeRouter.sol";

contract DeployBridgeRouterTest is Test {
    DeployBridgeRouter internal script;
    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal usdc = makeAddr("usdc");

    function setUp() public {
        script = new DeployBridgeRouter();
    }

    // vm.setEnv writes the process env for the rest of the run and there is no unset cheatcode,
    // so the absent-env path can't be tested deterministically - the defaults are asserted on the
    // script's constants instead.
    function test_defaultFeeValuesMatchTheBackendRule() public view {
        assertEq(script.DEFAULT_FEE_BPS(), 5);
        assertEq(script.DEFAULT_FLAT_FEE_CAP(), 1_000_000);
    }

    function test_envConfigurationIsRead() public {
        vm.setEnv("ROUTER_OWNER", vm.toString(owner));
        vm.setEnv("ROUTER_USDC", vm.toString(usdc));
        vm.setEnv("ROUTER_TREASURY", vm.toString(treasury));
        vm.setEnv("ROUTER_FEE_BPS", "25");
        vm.setEnv("ROUTER_FLAT_FEE_CAP", "2000000");
        FazerBridgeRouter router = script.run();
        assertEq(router.owner(), owner);
        assertEq(router.treasury(), treasury);
        assertEq(address(router.usdc()), usdc);
        assertEq(router.feeBps(), 25);
        assertEq(router.flatFeeCap(), 2_000_000);
        assertEq(address(router.tokenMessenger()), 0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA);
    }

    function test_refusesAZeroTreasury() public {
        vm.expectRevert(FazerBridgeRouter.ZeroAddress.selector);
        script.deploy(owner, usdc, address(0), 5, 1_000_000);
    }

    // One revert per test: deploy() broadcasts, and expectRevert leaves the broadcast open.
    function test_refusesFeeBpsAboveTheHardMax() public {
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        script.deploy(owner, usdc, treasury, 101, 1_000_000);
    }

    function test_refusesFlatCapAboveTheHardMax() public {
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        script.deploy(owner, usdc, treasury, 5, 5_000_001);
    }
}
