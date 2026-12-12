// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Circle CCTP V2 TokenMessenger entrypoints used by the router.
/// Both functions burn `amount` of `burnToken` from the caller and emit a crosschain message;
/// neither returns a value (the nonce lives on the DepositForBurn event, not the return data).
/// `destinationCaller` of bytes32(0) lets anyone relay the mint - required for the Forwarding
/// Service and for user self-claim.
interface ITokenMessengerV2 {
    function depositForBurn(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold
    ) external;

    function depositForBurnWithHook(
        uint256 amount,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        address burnToken,
        bytes32 destinationCaller,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData
    ) external;
}
