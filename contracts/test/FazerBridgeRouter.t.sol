// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {FazerBridgeRouter} from "../src/FazerBridgeRouter.sol";
import {TestToken} from "./mocks/TestToken.sol";
import {MockTokenMessenger} from "./mocks/MockTokenMessenger.sol";

contract FazerBridgeRouterTest is Test {
    TestToken internal usdc;
    MockTokenMessenger internal messenger;
    FazerBridgeRouter internal router;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal user = makeAddr("user");

    uint256 internal constant FEE_BPS = 5; // 0.05%
    uint256 internal constant FLAT_CAP = 1_000_000; // 1 USDC
    uint32 internal constant DEST_DOMAIN = 6;

    bytes32 internal constant RECIPIENT = bytes32(uint256(0xbeef));
    bytes internal constant HOOK = hex"636374702d666f7277617264000000000000000000000000000000000000000000";

    function setUp() public {
        usdc = new TestToken();
        messenger = new MockTokenMessenger(IERC20(address(usdc)));
        router = new FazerBridgeRouter(owner, address(usdc), address(messenger), treasury, FEE_BPS, FLAT_CAP);
        usdc.mint(user, 1_000_000_000); // 1000 USDC
        vm.prank(user);
        usdc.approve(address(router), type(uint256).max);
    }

    function _bridge(uint256 amount, uint256 fee) internal {
        vm.prank(user);
        router.bridge(amount, fee, DEST_DOMAIN, RECIPIENT, amount - 1, 2000, "");
    }

    function test_bridgeWithoutFeeBurnsTheWholeAmount() public {
        uint256 amount = 100_000_000;
        vm.expectEmit(address(router));
        emit FazerBridgeRouter.Bridged(user, amount, 0, DEST_DOMAIN, RECIPIENT, amount - 1, 2000, false);
        _bridge(amount, 0);

        assertEq(messenger.calls(), 1);
        assertEq(messenger.lastAmount(), amount);
        assertEq(messenger.lastDestinationDomain(), DEST_DOMAIN);
        assertEq(messenger.lastMintRecipient(), RECIPIENT);
        assertEq(messenger.lastBurnToken(), address(usdc));
        assertEq(messenger.lastDestinationCaller(), bytes32(0));
        assertEq(messenger.lastMaxFee(), amount - 1);
        assertEq(messenger.lastMinFinalityThreshold(), 2000);
        assertFalse(messenger.usedHook());
        assertEq(usdc.balanceOf(address(messenger)), amount);
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(usdc.allowance(address(router), address(messenger)), 0);
    }

    function test_bridgeWithFeeSendsItToTreasury() public {
        uint256 amount = 100_000_000;
        uint256 fee = (amount * FEE_BPS) / 10_000; // 50_000 - inside cap
        _bridge(amount, fee);
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(address(messenger)), amount);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(usdc.balanceOf(user), 1_000_000_000 - amount - fee);
    }

    function test_feeAtCapIsAccepted() public {
        uint256 amount = 10_000_000;
        uint256 cap = (amount * FEE_BPS) / 10_000 + FLAT_CAP;
        _bridge(amount, cap);
        assertEq(usdc.balanceOf(treasury), cap);
    }

    function test_feeAboveCapRevertsAndNothingMoves() public {
        uint256 amount = 10_000_000;
        uint256 cap = (amount * FEE_BPS) / 10_000 + FLAT_CAP;
        uint256 balanceBefore = usdc.balanceOf(user);
        vm.expectRevert(abi.encodeWithSelector(FazerBridgeRouter.FeeAboveCap.selector, cap + 1, cap));
        _bridge(amount, cap + 1);
        assertEq(usdc.balanceOf(user), balanceBefore);
        assertEq(messenger.calls(), 0);
        assertEq(usdc.balanceOf(treasury), 0);
    }

    function test_hookDataRoutesToDepositForBurnWithHook() public {
        uint256 amount = 50_000_000;
        vm.prank(user);
        router.bridge(amount, 0, DEST_DOMAIN, RECIPIENT, 1, 1000, HOOK);
        assertTrue(messenger.usedHook());
        assertEq(messenger.lastHookData(), HOOK);
        assertEq(messenger.lastMinFinalityThreshold(), 1000);
    }

    function test_burnRevertRevertsTheWholeCall() public {
        messenger.setReverting(true);
        uint256 amount = 10_000_000;
        uint256 fee = 1;
        uint256 balanceBefore = usdc.balanceOf(user);
        vm.expectRevert("burn reverted");
        _bridge(amount, fee);
        assertEq(usdc.balanceOf(user), balanceBefore);
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    function test_residueCheckRevertsIfMessengerPullsLess() public {
        uint256 amount = 10_000_000;
        messenger.setPullAmount(amount - 1); // pulls 1 unit short
        vm.expectRevert(abi.encodeWithSelector(FazerBridgeRouter.ResidualBalance.selector, 1));
        _bridge(amount, 0);
    }

    function test_pauseBlocksBridgesAndUnpauseRestores() public {
        vm.prank(owner);
        router.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _bridge(1_000_000, 0);
        vm.prank(owner);
        router.unpause();
        _bridge(1_000_000, 0);
        assertEq(messenger.calls(), 1);
    }

    function test_onlyOwnerCanPause() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, user));
        vm.prank(user);
        router.pause();
    }

    function test_validatesInputs() public {
        vm.startPrank(user);
        vm.expectRevert(FazerBridgeRouter.ZeroAmount.selector);
        router.bridge(0, 0, DEST_DOMAIN, RECIPIENT, 0, 2000, "");
        vm.expectRevert(FazerBridgeRouter.ZeroMintRecipient.selector);
        router.bridge(1_000_000, 0, DEST_DOMAIN, bytes32(0), 0, 2000, "");
        vm.expectRevert(FazerBridgeRouter.MaxFeeNotBelowAmount.selector);
        router.bridge(1_000_000, 0, DEST_DOMAIN, RECIPIENT, 1_000_000, 2000, "");
        vm.stopPrank();
    }

    function test_ownerConfigSettersAndCaps() public {
        vm.startPrank(owner);
        router.setFeeBps(50);
        assertEq(router.feeBps(), 50);
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        router.setFeeBps(101);
        router.setFlatFeeCap(5_000_000);
        assertEq(router.flatFeeCap(), 5_000_000);
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        router.setFlatFeeCap(5_000_001);
        router.setTreasury(makeAddr("treasury2"));
        assertEq(router.treasury(), makeAddr("treasury2"));
        vm.expectRevert(FazerBridgeRouter.ZeroAddress.selector);
        router.setTreasury(address(0));
        vm.stopPrank();
    }

    function test_onlyOwnerCanSetConfig() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, user));
        vm.prank(user);
        router.setFeeBps(10);
    }

    function test_constructorValidates() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new FazerBridgeRouter(address(0), address(usdc), address(messenger), treasury, 0, 0);
        vm.expectRevert(FazerBridgeRouter.ZeroAddress.selector);
        new FazerBridgeRouter(owner, address(0), address(messenger), treasury, 0, 0);
        vm.expectRevert(FazerBridgeRouter.ZeroAddress.selector);
        new FazerBridgeRouter(owner, address(usdc), address(0), treasury, 0, 0);
        vm.expectRevert(FazerBridgeRouter.ZeroAddress.selector);
        new FazerBridgeRouter(owner, address(usdc), address(messenger), address(0), 0, 0);
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        new FazerBridgeRouter(owner, address(usdc), address(messenger), treasury, 101, 0);
        vm.expectRevert(FazerBridgeRouter.ConfigAboveHardMax.selector);
        new FazerBridgeRouter(owner, address(usdc), address(messenger), treasury, 0, 5_000_001);
    }

    function test_ownable2StepTransfer() public {
        address newOwner = makeAddr("newOwner");
        vm.prank(owner);
        router.transferOwnership(newOwner);
        assertEq(router.owner(), owner);
        assertEq(router.pendingOwner(), newOwner);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, user));
        vm.prank(user);
        router.acceptOwnership();
        vm.prank(newOwner);
        router.acceptOwnership();
        assertEq(router.owner(), newOwner);
    }

    function test_rescueOnlyOwnerAndWorks() public {
        usdc.mint(address(router), 123);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, user));
        vm.prank(user);
        router.rescue(address(usdc), user, 123);
        vm.prank(owner);
        router.rescue(address(usdc), owner, 123);
        assertEq(usdc.balanceOf(owner), 123);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    function testFuzz_anyFeeWithinCapMovesExactly(uint256 amount, uint256 fee) public {
        amount = bound(amount, 2, 500_000_000);
        uint256 cap = (amount * FEE_BPS) / 10_000 + FLAT_CAP;
        fee = bound(fee, 0, cap);
        _bridge(amount, fee);
        assertEq(usdc.balanceOf(treasury), fee);
        assertEq(usdc.balanceOf(address(messenger)), amount);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(usdc.allowance(address(router), address(messenger)), 0);
    }

    function testFuzz_feeAboveCapAlwaysReverts(uint256 amount, uint256 extra) public {
        amount = bound(amount, 2, 500_000_000);
        uint256 cap = (amount * FEE_BPS) / 10_000 + FLAT_CAP;
        extra = bound(extra, 1, 1_000_000_000);
        vm.expectRevert(abi.encodeWithSelector(FazerBridgeRouter.FeeAboveCap.selector, cap + extra, cap));
        _bridge(amount, cap + extra);
    }
}
