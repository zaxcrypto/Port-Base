// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Stand-in for Circle Gateway's `GatewayWallet.depositFor` in router unit tests.
contract MockGatewayWallet {
    mapping(address token => mapping(address depositor => uint256 balance)) public balances;
    uint256 public pullOverride = type(uint256).max;
    bool public reverting;

    function setPullOverride(uint256 amount) external {
        pullOverride = amount;
    }

    function setReverting(bool value) external {
        reverting = value;
    }

    function depositFor(address token, address depositor, uint256 value) external {
        require(!reverting, "gateway reverted");
        uint256 pull = pullOverride < value ? pullOverride : value;
        if (pull > 0) {
            IERC20(token).transferFrom(msg.sender, address(this), pull);
        }
        balances[token][depositor] += pull;
    }
}
