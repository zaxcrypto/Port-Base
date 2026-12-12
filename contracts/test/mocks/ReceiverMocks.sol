// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FazerMultiEscrow} from "../../src/FazerMultiEscrow.sol";

/// @dev An address whose receive() always reverts: native payouts to it must fail.
contract RejectingReceiver {
    error NoEthThanks();

    /// Sends a native-ETH escrow deposit out of this contract, so refunds target it.
    function depositNative(
        FazerMultiEscrow escrow,
        uint256 total,
        uint256 fee,
        bytes32 recipient,
        uint256 refundDelay
    ) external payable returns (uint256) {
        return escrow.deposit{value: msg.value}(address(0), total, fee, recipient, refundDelay);
    }

    receive() external payable {
        revert NoEthThanks();
    }
}

/// @dev On receiving ETH, calls back into the escrow with an armed payload (a second claim, a
/// refund, or a deposit). The reentrancy guard must kill every attempt; the outcome is recorded
/// for the test to assert.
contract ReentrantReceiver {
    FazerMultiEscrow public escrow;
    bytes public attack;
    bool public armed;
    bool public reenterSucceeded;

    constructor(FazerMultiEscrow escrow_) {
        escrow = escrow_;
    }

    function depositNative(uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay)
        external
        payable
        returns (uint256)
    {
        return escrow.deposit{value: msg.value}(address(0), total, fee, recipient, refundDelay);
    }

    function arm(bytes calldata attack_) external {
        attack = attack_;
        armed = true;
        reenterSucceeded = false;
    }

    receive() external payable {
        if (!armed || attack.length == 0) return;
        armed = false;
        (bool ok,) = address(escrow).call(attack);
        reenterSucceeded = ok;
    }
}
