// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {DotsPayEscrow} from "../src/DotsPayEscrow.sol";
import {FazerMultiEscrow} from "../src/FazerMultiEscrow.sol";
import {FazerBridgeRouter} from "../src/FazerBridgeRouter.sol";
import {FazerGaslessRouter} from "../src/FazerGaslessRouter.sol";

contract FeeOnTransferMockToken is ERC20 {
    uint256 public immutable feeBps;

    constructor(uint256 _feeBps) ERC20("FeeToken", "FEE") {
        feeBps = _feeBps;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0) && feeBps > 0) {
            uint256 burnAmount = (value * feeBps) / 10_000;
            if (burnAmount > 0) {
                super._update(from, address(0), burnAmount);
                super._update(from, to, value - burnAmount);
                return;
            }
        }
        super._update(from, to, value);
    }
}

contract RejectingNativeWallet {
    function depositNative(FazerMultiEscrow escrow, bytes32 recipient, uint256 refundDelay)
        external
        payable
        returns (uint256)
    {
        return escrow.deposit{value: msg.value}(address(0), msg.value, 0, recipient, refundDelay);
    }

    function forwardPendingNative(FazerMultiEscrow escrow, address to) external {
        escrow.withdrawPendingNativeTo(to);
    }
}

contract EscrowSecurityHardeningTest is Test {
    address owner = makeAddr("owner");
    address signer = makeAddr("signer");
    address treasury = makeAddr("treasury");
    address alice = makeAddr("alice");
    address forwardTo = makeAddr("forwardTo");
    bytes32 recipient = keccak256("x:12345");

    DotsPayEscrow dots;
    FazerMultiEscrow multi;
    FeeOnTransferMockToken feeToken;

    function setUp() public {
        feeToken = new FeeOnTransferMockToken(100); // 1% transfer fee
        dots = new DotsPayEscrow(owner, signer, address(feeToken), treasury);

        address[] memory tokens = new address[](1);
        tokens[0] = address(0); // native ETH
        multi = new FazerMultiEscrow(owner, signer, treasury, tokens);

        feeToken.mint(alice, 1000e6);
    }

    function test_dotsDepositRevertsOnFeeOnTransferToken() public {
        vm.startPrank(alice);
        feeToken.approve(address(dots), 100e6);
        vm.expectRevert(abi.encodeWithSelector(DotsPayEscrow.UnexpectedPullAmount.selector, 99e6, 100e6));
        dots.deposit(address(feeToken), 100e6, 0, recipient, 1 days);
        vm.stopPrank();
    }

    function test_renounceOwnershipRevertsOnBothEscrows() public {
        vm.prank(owner);
        vm.expectRevert(DotsPayEscrow.RenounceOwnershipDisabled.selector);
        dots.renounceOwnership();
        assertEq(dots.owner(), owner);

        vm.prank(owner);
        vm.expectRevert(FazerMultiEscrow.RenounceOwnershipDisabled.selector);
        multi.renounceOwnership();
        assertEq(multi.owner(), owner);
    }

    function test_nativeRefundCreditsPendingAndAllowsSafePullForward() public {
        RejectingNativeWallet wallet = new RejectingNativeWallet();
        vm.deal(address(wallet), 1 ether);

        uint256 id = wallet.depositNative{value: 1 ether}(multi, recipient, 1 days);
        vm.warp(block.timestamp + 1 days);

        // Direct refund to rejecting contract wallet must NOT revert; it credits pendingNativeWithdrawals.
        vm.expectEmit(true, false, false, true);
        emit FazerMultiEscrow.NativeWithdrawalPending(address(wallet), 1 ether);
        multi.refund(id);

        assertEq(multi.pendingNativeWithdrawals(address(wallet)), 1 ether);
        assertEq(multi.heldTotal(address(0)), 0);

        // Contract wallet forwards its pending ETH safely to a valid receiver.
        uint256 beforeBal = forwardTo.balance;
        wallet.forwardPendingNative(multi, forwardTo);
        assertEq(multi.pendingNativeWithdrawals(address(wallet)), 0);
        assertEq(forwardTo.balance, beforeBal + 1 ether);
    }

    function test_withdrawPendingNativeZeroesAndRevertsWhenEmpty() public {
        vm.prank(alice);
        vm.expectRevert(FazerMultiEscrow.ZeroAmount.selector);
        multi.withdrawPendingNative();
    }

    function test_renounceOwnershipRevertsOnBothRouters() public {
        address messenger = makeAddr("messenger");
        FazerBridgeRouter bridgeRouter =
            new FazerBridgeRouter(owner, address(feeToken), messenger, treasury, 5, 100_000);
        FazerGaslessRouter gaslessRouter = new FazerGaslessRouter(
            owner, address(feeToken), messenger, address(0), treasury, 5, 100_000, owner
        );

        vm.prank(owner);
        vm.expectRevert(FazerBridgeRouter.RenounceOwnershipDisabled.selector);
        bridgeRouter.renounceOwnership();
        assertEq(bridgeRouter.owner(), owner);

        vm.prank(owner);
        vm.expectRevert(FazerGaslessRouter.RenounceOwnershipDisabled.selector);
        gaslessRouter.renounceOwnership();
        assertEq(gaslessRouter.owner(), owner);
    }

    function test_escrowsRejectSelfAsDestinationOrTreasury() public {
        vm.prank(alice);
        vm.expectRevert(DotsPayEscrow.InvalidDestination.selector);
        dots.pay(address(feeToken), address(dots), 10e6, 0);

        vm.prank(owner);
        vm.expectRevert(DotsPayEscrow.InvalidDestination.selector);
        dots.setTreasury(address(dots));

        vm.deal(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(FazerMultiEscrow.InvalidDestination.selector);
        multi.pay{value: 1 ether}(address(0), address(multi), 1 ether, 0);

        vm.prank(owner);
        vm.expectRevert(FazerMultiEscrow.InvalidDestination.selector);
        multi.setTreasury(address(multi));
    }

    function test_multiEscrow_nativePayWithRejectingTreasuryCreditsPendingInsteadOfReverting() public {
        RejectingNativeWallet rejectingTreasury = new RejectingNativeWallet();
        vm.prank(owner);
        multi.setTreasury(address(rejectingTreasury));

        address payee = makeAddr("nativePayRecipient");
        uint256 total = 1 ether;
        uint256 fee = 0.005 ether;

        vm.deal(alice, total);
        vm.prank(alice);
        multi.pay{value: total}(address(0), payee, total, fee);

        assertEq(payee.balance, total - fee);
        assertEq(multi.pendingNativeWithdrawals(address(rejectingTreasury)), fee);

        address safeSweep = makeAddr("treasurySweep");
        rejectingTreasury.forwardPendingNative(multi, safeSweep);
        assertEq(safeSweep.balance, fee);
        assertEq(multi.pendingNativeWithdrawals(address(rejectingTreasury)), 0);
    }
}
