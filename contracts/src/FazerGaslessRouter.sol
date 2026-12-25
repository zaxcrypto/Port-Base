// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IEIP3009} from "./interfaces/IEIP3009.sol";
import {IGatewayWallet} from "./interfaces/IGatewayWallet.sol";
import {ITokenMessengerV2} from "./interfaces/ITokenMessengerV2.sol";

/// @title FazerGaslessRouter
/// @notice Atomic EIP-3009 (`receiveWithAuthorization`) router for Fazer's EOA user wallets across all
/// EVM chains: the user signs one off-chain EIP-712 authorization for `amount + fee` (`fee` = buffered
/// native gas in USDC + Fazer protocol fee), and Fazer's relayer executes the bridge, P2P transfer, or
/// Circle Gateway deposit in a single transaction with zero native gas required in the user's EOA.
/// @dev `receiveWithAuthorization` enforces `to == msg.sender == address(this)` inside Circle's USDC
/// contract, preventing mempool front-running of authorizations. The router holds zero funds at rest
/// and asserts its own USDC balance is unchanged at the end of every call.
contract FazerGaslessRouter is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Highest `feeBps` the owner can set: 1%.
    uint16 public constant HARD_MAX_FEE_BPS = 100;
    /// @notice Highest `flatFeeCap` the owner can set: 5 USDC (6 decimals).
    uint256 public constant HARD_MAX_FLAT_FEE = 5_000_000;

    bytes32 public constant BRIDGE_INTENT_TYPEHASH = keccak256(
        "FazerBridgeIntent(address router,uint256 chainId,address from,uint256 amount,uint256 fee,uint32 destinationDomain,bytes32 mintRecipient,uint256 maxFee,uint32 minFinalityThreshold,bytes32 hookDataHash,bytes32 salt)"
    );
    bytes32 public constant TRANSFER_INTENT_TYPEHASH = keccak256(
        "FazerTransferIntent(address router,uint256 chainId,address from,address to,uint256 amount,uint256 fee,bytes32 salt)"
    );
    bytes32 public constant GATEWAY_DEPOSIT_INTENT_TYPEHASH = keccak256(
        "FazerGatewayDepositIntent(address router,uint256 chainId,address depositor,uint256 amount,uint256 fee,bytes32 salt)"
    );

    IEIP3009 public immutable usdc;
    ITokenMessengerV2 public immutable tokenMessenger;
    /// @notice Circle `GatewayWallet` on chains where Gateway is deployed; `address(0)` where unsupported.
    IGatewayWallet public immutable gatewayWallet;

    /// @notice Proportional part of the fee bound, in basis points of `amount`.
    uint256 public feeBps;
    /// @notice Flat part of the fee bound, covering native gas recovery in USDC.
    uint256 public flatFeeCap;
    /// @notice Receives Fazer protocol + gas-recovery fees.
    address public treasury;

    /// @notice Backend relayers allowed to execute user-signed EIP-3009 intents.
    mapping(address => bool) public isRelayer;

    struct BridgeParams {
        address from;
        uint256 amount;
        uint256 fee;
        uint32 destinationDomain;
        bytes32 mintRecipient;
        uint256 maxFee;
        uint32 minFinalityThreshold;
        bytes hookData;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
        bytes authSignature;
    }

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
    event TransferredWithFee(address indexed from, address indexed to, uint256 amount, uint256 fee);
    event GatewayDeposited(address indexed depositor, uint256 amount, uint256 fee);
    event FeeBpsUpdated(uint256 feeBps);
    event FlatFeeCapUpdated(uint256 flatFeeCap);
    event TreasuryUpdated(address treasury);
    event Rescued(address indexed token, address indexed to, uint256 amount);
    event RelayerUpdated(address indexed relayer, bool allowed);

    error ZeroAddress();
    error InvalidRecipient();
    error ZeroAmount();
    error ZeroMintRecipient();
    error MaxFeeNotBelowAmount();
    error FeeAboveCap(uint256 fee, uint256 cap);
    error ConfigAboveHardMax();
    error InvalidSignatureLength();
    error GatewayNotConfigured();
    error UnexpectedPullAmount(uint256 received, uint256 expected);
    error ResidualBalance(uint256 balance);
    error UnauthorizedRelayer(address caller);
    error RenounceOwnershipDisabled();

    modifier onlyRelayer() {
        if (!isRelayer[msg.sender]) revert UnauthorizedRelayer(msg.sender);
        _;
    }

    constructor(
        address owner_,
        address usdc_,
        address tokenMessenger_,
        address gatewayWallet_,
        address treasury_,
        uint256 feeBps_,
        uint256 flatFeeCap_,
        address initialRelayer_
    ) Ownable(owner_) {
        if (
            usdc_ == address(0) || tokenMessenger_ == address(0) || treasury_ == address(0)
                || initialRelayer_ == address(0)
        ) {
            revert ZeroAddress();
        }
        if (feeBps_ > HARD_MAX_FEE_BPS || flatFeeCap_ > HARD_MAX_FLAT_FEE) revert ConfigAboveHardMax();
        usdc = IEIP3009(usdc_);
        tokenMessenger = ITokenMessengerV2(tokenMessenger_);
        gatewayWallet = IGatewayWallet(gatewayWallet_);
        treasury = treasury_;
        feeBps = feeBps_;
        flatFeeCap = flatFeeCap_;
        isRelayer[initialRelayer_] = true;
        emit RelayerUpdated(initialRelayer_, true);
        emit TreasuryUpdated(treasury_);
        emit FeeBpsUpdated(feeBps_);
        emit FlatFeeCapUpdated(flatFeeCap_);
    }

    /// @notice Gasless CCTP V2 burn + atomic fee settlement via EIP-3009 `receiveWithAuthorization`.
    function bridgeWithAuthorization(BridgeParams calldata p)
        external
        nonReentrant
        onlyRelayer
        whenNotPaused
    {
        if (p.from == address(0)) revert ZeroAddress();
        if (p.amount == 0) revert ZeroAmount();
        if (p.mintRecipient == bytes32(0)) revert ZeroMintRecipient();
        if (p.maxFee >= p.amount) revert MaxFeeNotBelowAmount();
        _enforceFeeCap(p.amount, p.fee);

        emit Bridged(
            p.from,
            p.amount,
            p.fee,
            p.destinationDomain,
            p.mintRecipient,
            p.maxFee,
            p.minFinalityThreshold,
            p.hookData.length > 0
        );

        uint256 routerBefore = usdc.balanceOf(address(this));
        bytes32 boundNonce = bridgeIntentNonce(
            p.from,
            p.amount,
            p.fee,
            p.destinationDomain,
            p.mintRecipient,
            p.maxFee,
            p.minFinalityThreshold,
            p.hookData,
            p.nonce
        );
        _pullWithAuthorization(
            p.from, p.amount + p.fee, p.validAfter, p.validBefore, boundNonce, p.authSignature, routerBefore
        );
        _executeBurn(
            p.amount,
            p.fee,
            p.destinationDomain,
            p.mintRecipient,
            p.maxFee,
            p.minFinalityThreshold,
            p.hookData,
            routerBefore
        );
    }

    /// @notice Direct allowance-based CCTP V2 burn + atomic fee settlement (backwards-compatible with v1).
    function bridge(
        uint256 amount,
        uint256 fee,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData
    ) external nonReentrant whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        if (mintRecipient == bytes32(0)) revert ZeroMintRecipient();
        if (maxFee >= amount) revert MaxFeeNotBelowAmount();
        _enforceFeeCap(amount, fee);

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
        IERC20(address(usdc)).safeTransferFrom(msg.sender, address(this), amount + fee);
        _executeBurn(
            amount,
            fee,
            destinationDomain,
            mintRecipient,
            maxFee,
            minFinalityThreshold,
            hookData,
            routerBefore
        );
    }

    /// @notice Gasless P2P USDC transfer + atomic fee settlement via EIP-3009 `receiveWithAuthorization`.
    /// Pulls `amount + fee` from `from`, sends `amount` to `to`, and sends `fee` to `treasury`.
    function transferWithAuthorizationFee(
        address from,
        address to,
        uint256 amount,
        uint256 fee,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata authSignature
    ) external nonReentrant onlyRelayer whenNotPaused {
        if (from == address(0) || to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert InvalidRecipient();
        if (amount == 0) revert ZeroAmount();
        _enforceFeeCap(amount, fee);

        emit TransferredWithFee(from, to, amount, fee);

        uint256 routerBefore = usdc.balanceOf(address(this));
        bytes32 boundNonce = transferIntentNonce(from, to, amount, fee, nonce);
        _pullWithAuthorization(
            from, amount + fee, validAfter, validBefore, boundNonce, authSignature, routerBefore
        );

        IERC20 token = IERC20(address(usdc));
        token.safeTransfer(to, amount);
        if (fee > 0) {
            token.safeTransfer(treasury, fee);
        }
        uint256 residue = usdc.balanceOf(address(this));
        if (residue != routerBefore) revert ResidualBalance(residue);
    }

    /// @notice Gasless Circle Gateway deposit + atomic gas-fee recovery via EIP-3009 `receiveWithAuthorization`.
    /// Credits `depositor`'s unified Gateway balance via `GatewayWallet.depositFor`.
    function depositGatewayWithAuthorization(
        address depositor,
        uint256 amount,
        uint256 fee,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata authSignature
    ) external nonReentrant onlyRelayer whenNotPaused {
        if (address(gatewayWallet) == address(0)) revert GatewayNotConfigured();
        if (depositor == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        _enforceFeeCap(amount, fee);

        emit GatewayDeposited(depositor, amount, fee);

        uint256 routerBefore = usdc.balanceOf(address(this));
        bytes32 boundNonce = gatewayDepositIntentNonce(depositor, amount, fee, nonce);
        _pullWithAuthorization(
            depositor, amount + fee, validAfter, validBefore, boundNonce, authSignature, routerBefore
        );

        IERC20 token = IERC20(address(usdc));
        if (fee > 0) {
            token.safeTransfer(treasury, fee);
        }
        token.forceApprove(address(gatewayWallet), amount);
        gatewayWallet.depositFor(address(usdc), depositor, amount);

        uint256 residue = usdc.balanceOf(address(this));
        if (residue != routerBefore) revert ResidualBalance(residue);
    }

    /// @notice EIP-3009 nonce bound to the exact bridge intent; callers pass the salt as `nonce`.
    function bridgeIntentNonce(
        address from,
        uint256 amount,
        uint256 fee,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData,
        bytes32 salt
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                BRIDGE_INTENT_TYPEHASH,
                address(this),
                block.chainid,
                from,
                amount,
                fee,
                destinationDomain,
                mintRecipient,
                maxFee,
                minFinalityThreshold,
                keccak256(hookData),
                salt
            )
        );
    }

    /// @notice EIP-3009 nonce bound to the exact transfer intent; callers pass the salt as `nonce`.
    function transferIntentNonce(address from, address to, uint256 amount, uint256 fee, bytes32 salt)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(TRANSFER_INTENT_TYPEHASH, address(this), block.chainid, from, to, amount, fee, salt)
        );
    }

    /// @notice EIP-3009 nonce bound to the exact Gateway deposit intent; callers pass the salt as `nonce`.
    function gatewayDepositIntentNonce(address depositor, uint256 amount, uint256 fee, bytes32 salt)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(
                GATEWAY_DEPOSIT_INTENT_TYPEHASH, address(this), block.chainid, depositor, amount, fee, salt
            )
        );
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

    function setRelayer(address relayer_, bool allowed) external onlyOwner {
        if (relayer_ == address(0)) revert ZeroAddress();
        // forge-lint: disable-next-line(missing-events-access-control) -- RelayerUpdated is emitted immediately below.
        isRelayer[relayer_] = allowed;
        emit RelayerUpdated(relayer_, allowed);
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

    function _enforceFeeCap(uint256 amount, uint256 fee) private view {
        uint256 cap = (amount * feeBps) / 10_000 + flatFeeCap;
        if (fee > cap) revert FeeAboveCap(fee, cap);
    }

    function _pullWithAuthorization(
        address from,
        uint256 total,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata authSignature,
        uint256 balanceBefore
    ) private {
        if (authSignature.length != 65) revert InvalidSignatureLength();
        bytes32 r = bytes32(authSignature[0:32]);
        bytes32 s = bytes32(authSignature[32:64]);
        uint8 v = uint8(authSignature[64]);
        if (v < 27) v += 27;

        usdc.receiveWithAuthorization(from, address(this), total, validAfter, validBefore, nonce, v, r, s);
        uint256 received = usdc.balanceOf(address(this)) - balanceBefore;
        if (received != total) revert UnexpectedPullAmount(received, total);
    }

    function _executeBurn(
        uint256 amount,
        uint256 fee,
        uint32 destinationDomain,
        bytes32 mintRecipient,
        uint256 maxFee,
        uint32 minFinalityThreshold,
        bytes calldata hookData,
        uint256 routerBefore
    ) private {
        IERC20 token = IERC20(address(usdc));
        if (fee > 0) {
            token.safeTransfer(treasury, fee);
        }
        token.forceApprove(address(tokenMessenger), amount);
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
        uint256 residue = usdc.balanceOf(address(this));
        if (residue != routerBefore) revert ResidualBalance(residue);
    }
}
