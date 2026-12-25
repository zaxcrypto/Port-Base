// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ITokenMessengerV2} from "./interfaces/ITokenMessengerV2.sol";

/// @title FazerBridgeRouter
/// @notice One atomic CCTP V2 burn plus the Fazer fee, replacing the backend's separate
/// approve → depositForBurn → fee-transfer sequence: the router pulls `amount + fee` from the
/// caller once, forwards `fee` to the treasury, approves the TokenMessenger for exactly `amount`,
/// and burns. If the burn reverts the whole call reverts - nothing is taken.
/// @dev `destinationCaller` is always bytes32(0): the user must be able to self-claim on the
/// destination, and Circle's Forwarding Service (hookData) does not support a restricted caller.
/// @dev The backend supplies `fee`; the contract bounds it by `amount * feeBps / 10_000 + flatFeeCap`
/// so a buggy or compromised backend can never charge more than the published policy. The router
/// should never hold funds - it asserts its own USDC balance is unchanged after every bridge, and
/// `rescue` exists for tokens sent here by mistake.
contract FazerBridgeRouter is Ownable2Step, Pausable {
    using SafeERC20 for IERC20;

    /// @notice Highest `feeBps` the owner can set: 1%.
    uint16 public constant HARD_MAX_FEE_BPS = 100;
    /// @notice Highest `flatFeeCap` the owner can set: 5 USDC (6 decimals).
    uint256 public constant HARD_MAX_FLAT_FEE = 5_000_000;

    IERC20 public immutable usdc;
    ITokenMessengerV2 public immutable tokenMessenger;

    /// @notice Proportional part of the fee bound, in basis points of `amount`.
    uint256 public feeBps;
    /// @notice Flat part of the fee bound, covering future gas recovery.
    uint256 public flatFeeCap;
    /// @notice Receives the Fazer fee on every bridge.
    address public treasury;

    event Bridged(
        address indexed sender,
        uint256 amount,
        uint256 fee,
        uint32 indexed destinationDomain,
        bytes32 indexed mintRecipient,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bool forwarded
    );
    event FeeBpsUpdated(uint256 feeBps);
    event FlatFeeCapUpdated(uint256 flatFeeCap);
    event TreasuryUpdated(address treasury);
    event Rescued(address indexed token, address indexed to, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error ZeroMintRecipient();
    error MaxFeeNotBelowAmount();
    error FeeAboveCap(uint256 fee, uint256 cap);
    error ConfigAboveHardMax();
    error ResidualBalance(uint256 balance);
    error RenounceOwnershipDisabled();

    constructor(
        address owner_,
        address usdc_,
        address tokenMessenger_,
        address treasury_,
        uint256 feeBps_,
        uint256 flatFeeCap_
    ) Ownable(owner_) {
        // A zero owner is already refused by OZ's Ownable constructor (OwnableInvalidOwner).
        if (usdc_ == address(0) || tokenMessenger_ == address(0) || treasury_ == address(0)) {
            revert ZeroAddress();
        }
        if (feeBps_ > HARD_MAX_FEE_BPS || flatFeeCap_ > HARD_MAX_FLAT_FEE) revert ConfigAboveHardMax();
        usdc = IERC20(usdc_);
        tokenMessenger = ITokenMessengerV2(tokenMessenger_);
        treasury = treasury_;
        feeBps = feeBps_;
        flatFeeCap = flatFeeCap_;
        emit TreasuryUpdated(treasury_);
        emit FeeBpsUpdated(feeBps_);
        emit FlatFeeCapUpdated(flatFeeCap_);
    }

    /// @notice Pulls `amount + fee` USDC from the caller, sends `fee` to the treasury and burns
    /// `amount` through CCTP V2. With non-empty `hookData` the burn goes through
    /// `depositForBurnWithHook` (Circle Forwarding Service); otherwise `depositForBurn`.
    function bridge(
        uint256 amount,
        uint256 fee,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData
    ) external whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        if (mintRecipient == bytes32(0)) revert ZeroMintRecipient();
        if (maxFee >= amount) revert MaxFeeNotBelowAmount();
        uint256 cap = (amount * feeBps) / 10_000 + flatFeeCap;
        if (fee > cap) revert FeeAboveCap(fee, cap);

        // Emitted before the external calls on purpose: any revert (burn failure or the residue
        // check) rolls the whole transaction back, log included - and it keeps the event ahead of
        // untrusted calls so off-chain consumers can never read a fabricated Bridged log.
        emit Bridged(
            msg.sender,
            amount,
            fee,
            destinationDomain,
            mintRecipient,
            maxFee,
            minFinalityThreshold,
            hookData.length > 0
        );

        uint256 routerBefore = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), amount + fee);
        if (fee > 0) {
            usdc.safeTransfer(treasury, fee);
        }
        usdc.forceApprove(address(tokenMessenger), amount);
        if (hookData.length == 0) {
            tokenMessenger.depositForBurn(
                amount,
                destinationDomain,
                mintRecipient,
                address(usdc),
                bytes32(0),
                maxFee,
                minFinalityThreshold
            );
        } else {
            tokenMessenger.depositForBurnWithHook(
                amount,
                destinationDomain,
                mintRecipient,
                address(usdc),
                bytes32(0),
                maxFee,
                minFinalityThreshold,
                hookData
            );
        }
        // The TokenMessenger is expected to pull exactly `amount`; anything left means it pulled
        // less (or a token behaved unexpectedly) and funds would sit stranded here.
        uint256 residue = usdc.balanceOf(address(this));
        if (residue != routerBefore) revert ResidualBalance(residue);
    }

    function setFeeBps(uint256 newFeeBps) external onlyOwner {
        if (newFeeBps > HARD_MAX_FEE_BPS) revert ConfigAboveHardMax();
        feeBps = newFeeBps;
        emit FeeBpsUpdated(newFeeBps);
    }

    function setFlatFeeCap(uint256 newFlatFeeCap) external onlyOwner {
        if (newFlatFeeCap > HARD_MAX_FLAT_FEE) revert ConfigAboveHardMax();
        flatFeeCap = newFlatFeeCap;
        emit FlatFeeCapUpdated(newFlatFeeCap);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        treasury = newTreasury;
        emit TreasuryUpdated(newTreasury);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Disabled so a paused router can never become permanently unrecoverable.
    function renounceOwnership() public pure override {
        revert RenounceOwnershipDisabled();
    }

    /// @notice Recovers tokens sent here by mistake; the router holds no funds by design.
    function rescue(address token, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
        emit Rescued(token, to, amount);
    }
}
