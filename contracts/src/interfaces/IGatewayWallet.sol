// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Minimal Circle Gateway `GatewayWallet` interface for gasless third-party deposits.
interface IGatewayWallet {
    function depositFor(address token, address depositor, uint256 value) external;
}
