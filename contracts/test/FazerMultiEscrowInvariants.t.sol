// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {FazerMultiEscrow} from "../src/FazerMultiEscrow.sol";
import {TestToken} from "./mocks/TestToken.sol";
import {MockERC20} from "./mocks/MockERC20.sol";

/// @dev Drives randomized deposit/claim/refund sequences over USDC + native ETH + an 8-decimal
/// token and ghosts the sum of Held obligations per asset, so the invariant can check both
/// `balance >= heldTotal` and `heldTotal == outstanding deposits`.
contract MultiEscrowHandler is Test {
    FazerMultiEscrow public escrow;
    TestToken public usdc;
    MockERC20 public stock;

    address public alice = makeAddr("alice");
    address public bob = makeAddr("bob");
    address internal treasury = makeAddr("treasury");
    uint256 internal signerKey = 0xA11CE;
    address internal signer;
    bytes32 internal constant RECIPIENT = keccak256("x:1:salt");

    uint256[] public ids;
    mapping(address token => uint256 held) public ghostHeld;

    constructor(FazerMultiEscrow escrow_, TestToken usdc_, MockERC20 stock_) {
        escrow = escrow_;
        usdc = usdc_;
        stock = stock_;
        signer = vm.addr(signerKey);
        usdc.mint(alice, 1_000_000_000e6);
        stock.mint(alice, 1_000_000_000e8);
        vm.prank(alice);
        usdc.approve(address(escrow), type(uint256).max);
        vm.prank(alice);
        stock.approve(address(escrow), type(uint256).max);
        vm.deal(alice, 100_000 ether);
    }

    function depositUsdc(uint256 totalSeed, uint256 feeSeed, uint256 delaySeed) external {
        uint256 total = bound(totalSeed, 1, 100_000e6);
        uint256 received = total; // TestToken has no transfer tax
        uint256 fee = (received * bound(feeSeed, 0, 100)) / 10_000;
        uint256 delay = bound(delaySeed, 1 days, 30 days);
        vm.prank(alice);
        uint256 id = escrow.deposit(address(usdc), total, fee, RECIPIENT, delay);
        ids.push(id);
        ghostHeld[address(usdc)] += total;
    }

    function depositStock(uint256 totalSeed, uint256 feeSeed, uint256 delaySeed) external {
        uint256 total = bound(totalSeed, 1, 100_000e8);
        uint256 fee = (total * bound(feeSeed, 0, 100)) / 10_000;
        uint256 delay = bound(delaySeed, 1 days, 30 days);
        vm.prank(alice);
        uint256 id = escrow.deposit(address(stock), total, fee, RECIPIENT, delay);
        ids.push(id);
        ghostHeld[address(stock)] += total;
    }

    function depositEth(uint256 totalSeed, uint256 feeSeed, uint256 delaySeed) external {
        uint256 total = bound(totalSeed, 1, 100 ether);
        uint256 fee = (total * bound(feeSeed, 0, 100)) / 10_000;
        uint256 delay = bound(delaySeed, 1 days, 30 days);
        vm.prank(alice);
        uint256 id = escrow.deposit{value: total}(address(0), total, fee, RECIPIENT, delay);
        ids.push(id);
        ghostHeld[address(0)] += total;
    }

    function claim(uint256 idx) external {
        if (ids.length == 0) return;
        uint256 id = ids[idx % ids.length];
        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        if (d.status != FazerMultiEscrow.Status.Held || block.timestamp >= d.refundAt) return;
        uint256 deadline = block.timestamp + 15 minutes;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, escrow.claimDigest(id, RECIPIENT, bob, deadline));
        escrow.claim(id, RECIPIENT, bob, deadline, abi.encodePacked(r, s, v));
        ghostHeld[d.token] -= d.amount + d.fee;
    }

    function refund(uint256 idx, uint256 warp) external {
        if (ids.length == 0) return;
        uint256 id = ids[idx % ids.length];
        FazerMultiEscrow.Deposit memory d = escrow.getDeposit(id);
        if (d.status != FazerMultiEscrow.Status.Held) return;
        vm.warp(d.refundAt + bound(warp, 0, 7 days));
        escrow.refund(id);
        ghostHeld[d.token] -= d.amount + d.fee;
    }
}

/// @title FazerMultiEscrow solvency invariants
contract FazerMultiEscrowInvariantsTest is StdInvariant, Test {
    FazerMultiEscrow internal escrow;
    TestToken internal usdc;
    MockERC20 internal stock;
    MultiEscrowHandler internal handler;

    function setUp() public {
        usdc = new TestToken();
        stock = new MockERC20("B20 Stock", "B20", 8);
        address[] memory tokens = new address[](3);
        tokens[0] = address(usdc);
        tokens[1] = address(0); // native ETH
        tokens[2] = address(stock);
        escrow = new FazerMultiEscrow(makeAddr("owner"), vm.addr(0xA11CE), makeAddr("treasury"), tokens);
        handler = new MultiEscrowHandler(escrow, usdc, stock);
        targetContract(address(handler));
    }

    function invariant_balanceCoversHeldTotal_perAsset() public view {
        assertGe(usdc.balanceOf(address(escrow)), escrow.heldTotal(address(usdc)));
        assertGe(stock.balanceOf(address(escrow)), escrow.heldTotal(address(stock)));
        assertGe(address(escrow).balance, escrow.heldTotal(address(0)));
    }

    function invariant_heldTotalEqualsOutstandingDeposits_perAsset() public view {
        assertEq(escrow.heldTotal(address(usdc)), handler.ghostHeld(address(usdc)));
        assertEq(escrow.heldTotal(address(stock)), handler.ghostHeld(address(stock)));
        assertEq(escrow.heldTotal(address(0)), handler.ghostHeld(address(0)));
    }
}
