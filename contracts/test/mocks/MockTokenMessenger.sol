// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Records depositForBurn / depositForBurnWithHook calls and pulls `amount` of the burn token
/// from the caller like the real TokenMessengerV2 does. `pullAmount` lets tests simulate a burn
/// that pulls less than requested (which must trip the router's residue check), and `reverting`
/// simulates a failed burn.
contract MockTokenMessenger {
    IERC20 public immutable burnToken;
    uint256 public pullAmount;
    bool public reverting;

    uint256 public lastAmount;
    uint32 public lastDestinationDomain;
    bytes32 public lastMintRecipient;
    address public lastBurnToken;
    bytes32 public lastDestinationCaller;
    uint256 public lastMaxFee;
    uint32 public lastMinFinalityThreshold;
    bytes public lastHookData;
    bool public usedHook;
    uint256 public calls;

    constructor(IERC20 burnToken_) {
        burnToken = burnToken_;
        pullAmount = type(uint256).max;
    }

    function setPullAmount(uint256 amount) external {
        pullAmount = amount;
    }

    function setReverting(bool value) external {
        reverting = value;
    }

    function depositForBurn(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken_,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold
    ) external {
        _record(
            amount,
            destinationDomain,
            mintRecipient,
            burnToken_,
            destinationCaller,
            maxFee,
            minFinalityThreshold,
            "",
            false
        );
    }

    function depositForBurnWithHook(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken_,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData
    ) external {
        _record(
            amount,
            destinationDomain,
            mintRecipient,
            burnToken_,
            destinationCaller,
            maxFee,
            minFinalityThreshold,
            hookData,
            true
        );
    }

    function _record(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken_,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes memory hookData,
        bool usedHook_
    ) internal {
        require(!reverting, "burn reverted");
        lastAmount = amount;
        lastDestinationDomain = destinationDomain;
        lastMintRecipient = mintRecipient;
        lastBurnToken = burnToken_;
        lastDestinationCaller = destinationCaller;
        lastMaxFee = maxFee;
        lastMinFinalityThreshold = minFinalityThreshold;
        lastHookData = hookData;
        usedHook = usedHook_;
        calls += 1;
        uint256 pull = pullAmount < amount ? pullAmount : amount;
        if (pull > 0) {
            burnToken.transferFrom(msg.sender, address(this), pull);
        }
    }
}
