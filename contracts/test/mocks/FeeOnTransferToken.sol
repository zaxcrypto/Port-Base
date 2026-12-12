// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev 18-decimal ERC-20 that burns 2% of every transfer/transferFrom at the destination hop:
/// the recipient gets value - value/50. Used to prove the escrow's balance-delta accounting can
/// never owe more than it holds. Mintable by anyone.
contract FeeOnTransferToken is ERC20 {
    /// 2% taken on every transfer.
    uint256 public constant FEE_BPS = 200;

    constructor() ERC20("FeeToken", "FEE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from == address(0) || to == address(0)) {
            super._update(from, to, value);
            return;
        }
        uint256 tax = (value * FEE_BPS) / 10_000;
        super._update(from, to, value - tax);
        if (tax > 0) super._update(from, address(0), tax);
    }
}
