// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IEIP3009} from "./interfaces/IEIP3009.sol";

/// @title DotsPayEscrow
/// @notice Moves Dots payments and takes the Dots fee in the same transaction.
/// `pay` sends to a recipient already on Dots. `deposit` holds funds for an X account that has no Dots
/// profile yet: the Dots backend checks that a claimer owns the X account (X sign-in on the website, or
/// a reply on X) and signs an EIP-712 claim; anyone can submit that claim. The sender gives each deposit a
/// refund delay between MIN_REFUND_DELAY and MAX_REFUND_DELAY; deposits nobody claims by then go back to
/// the sender.
/// @dev Fees are deducted: the sender pays `total`, the recipient gets `total - fee`. A deposit's fee
/// stays in escrow with it and goes to the treasury on claim, or back to the sender on refund, so nobody
/// pays a fee for a payment that never arrived. Standard sends cap fees at `MAX_FEE_BPS` (1%), while
/// EIP-3009 gasless auth sends allow up to `1% + MAX_AUTH_GAS_FEE` (`0.10 USDC`, assuming 6-decimal
/// USDC). `fee = 0` is intentionally supported for sponsored, free, and testnet flows. Only standard
/// ERC-20 tokens (non-rebasing, non-fee-on-transfer) are intended to be allow-listed.
/// @dev `recipient` is an opaque key chosen off-chain (a salted hash of the X user ID), so deposits
/// to the same person cannot be linked on-chain. Refunds keep working while the contract is paused.
contract DotsPayEscrow is EIP712, Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Held,
        Claimed,
        Refunded
    }

    struct DepositAuthIntent {
        address from;
        address token;
        uint256 total;
        uint256 fee;
        bytes32 recipient;
        uint256 refundDelay;
        bytes32 salt;
    }

    struct Deposit {
        address sender;
        uint64 createdAt;
        Status status;
        address token;
        /// @notice When claims stop and the sender can be refunded.
        uint64 refundAt;
        /// @notice What the recipient receives on claim (the total minus the fee).
        uint256 amount;
        /// @notice Goes to the treasury on claim, back to the sender on refund.
        uint256 fee;
        bytes32 recipient;
    }

    /// @notice Shortest and longest time a sender can give the recipient to claim before a refund opens.
    uint256 public constant MIN_REFUND_DELAY = 1 days;
    uint256 public constant MAX_REFUND_DELAY = 30 days;

    /// @notice Highest fee the contract accepts, in basis points of the total: 1%.
    uint256 public constant MAX_FEE_BPS = 100;
    /// @notice Flat gas-recovery allowance on EIP-3009 sends when a user exceeds the 50/day free Arc cap: 0.10 USDC.
    uint256 public constant MAX_AUTH_GAS_FEE = 100_000;

    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(uint256 depositId,bytes32 recipient,address to,uint256 deadline)");
    bytes32 public constant PAY_INTENT_TYPEHASH = keccak256(
        "DotsPayIntent(address escrow,uint256 chainId,address from,address token,address to,uint256 total,uint256 fee,bytes32 salt)"
    );
    bytes32 public constant DEPOSIT_INTENT_TYPEHASH = keccak256(
        "DotsDepositIntent(address escrow,uint256 chainId,address from,address token,uint256 total,uint256 fee,bytes32 recipient,uint256 refundDelay,bytes32 salt)"
    );

    /// @notice Backend key that signs claims after checking X ownership.
    address public claimSigner;

    /// @notice Receives Dots fees.
    address public treasury;

    /// @notice Tokens that can be deposited (USDC on Arc testnet at launch).
    mapping(address token => bool allowed) public isTokenAllowed;

    /// @notice Backend relayers allowed to execute user-signed EIP-3009 intents.
    mapping(address => bool) public isRelayer;

    /// @notice Number of deposits made; deposit IDs run from 1 to this value.
    uint256 public depositCount;

    mapping(uint256 depositId => Deposit) private _deposits;

    event Deposited(
        uint256 indexed depositId,
        address indexed sender,
        address indexed token,
        uint256 amount,
        uint256 fee,
        bytes32 recipient,
        uint256 refundAt
    );
    event Paid(
        address indexed sender, address indexed to, address indexed token, uint256 amount, uint256 fee
    );
    event Claimed(uint256 indexed depositId, address indexed to);
    event Refunded(uint256 indexed depositId, address indexed sender);
    event ClaimSignerUpdated(address indexed previousSigner, address indexed newSigner);
    event TokenAllowed(address indexed token, bool allowed);
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);
    event RelayerUpdated(address indexed relayer, bool allowed);

    error TokenNotAllowed(address token);
    error ZeroAmount();
    error ZeroRecipient();
    error ZeroAddress();
    error NotHeld(uint256 depositId);
    error ClaimExpired(uint256 deadline);
    error ClaimWindowClosed(uint256 depositId);
    error RecipientMismatch();
    error InvalidSigner();
    error RefundTooEarly(uint256 depositId, uint256 availableAt);
    error RefundDelayOutOfRange(uint256 refundDelay);
    error FeeTooHigh(uint256 fee, uint256 maxFee);
    error InvalidAuthSignatureLength();
    error UnexpectedPullAmount(uint256 received, uint256 expected);
    error UnauthorizedRelayer(address caller);
    error RenounceOwnershipDisabled();
    error InvalidDestination();

    modifier onlyRelayer() {
        if (!isRelayer[msg.sender]) revert UnauthorizedRelayer(msg.sender);
        _;
    }

    constructor(address initialOwner, address initialClaimSigner, address token, address initialTreasury)
        EIP712("DotsPayEscrow", "1")
        Ownable(initialOwner)
    {
        isRelayer[initialOwner] = true;
        emit RelayerUpdated(initialOwner, true);
        _setClaimSigner(initialClaimSigner);
        _setTokenAllowed(token, true);
        _setTreasury(initialTreasury);
    }

    /// @notice Pay `to`, who is already on Dots: they get `total - fee` and the treasury gets `fee`.
    function pay(address token, address to, uint256 total, uint256 fee) external nonReentrant whenNotPaused {
        _checkPayment(token, total, fee);
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert InvalidDestination();

        emit Paid(msg.sender, to, token, total - fee, fee);
        IERC20(token).safeTransferFrom(msg.sender, to, total - fee);
        if (fee > 0) IERC20(token).safeTransferFrom(msg.sender, treasury, fee);
    }

    /// @notice Lock `total` of `token` for the X account behind `recipient`; `fee` of it is the Dots fee.
    /// The recipient can claim until `refundDelay` seconds from now; after that only a refund is possible.
    function deposit(address token, uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 depositId)
    {
        _checkPayment(token, total, fee);
        if (recipient == bytes32(0)) revert ZeroRecipient();
        if (refundDelay < MIN_REFUND_DELAY || refundDelay > MAX_REFUND_DELAY) {
            revert RefundDelayOutOfRange(refundDelay);
        }

        uint256 refundAt = block.timestamp + refundDelay;
        depositId = ++depositCount;
        _deposits[depositId] = Deposit({
            sender: msg.sender,
            // forge-lint: disable-next-line(unsafe-typecast) -- uint64 seconds last ~584 billion years
            createdAt: uint64(block.timestamp),
            status: Status.Held,
            token: token,
            // forge-lint: disable-next-line(unsafe-typecast) -- at most 30 days later, as above
            refundAt: uint64(refundAt),
            amount: total - fee,
            fee: fee,
            recipient: recipient
        });

        emit Deposited(depositId, msg.sender, token, total - fee, fee, recipient, refundAt);
        uint256 beforeBal = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), total);
        uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
        if (received != total) revert UnexpectedPullAmount(received, total);
    }

    /// @notice Gasless direct payment via EIP-3009 `receiveWithAuthorization`: pulls `total` from `from`
    /// in a single relayed transaction (no separate `approve`, zero user native gas), sends `total - fee`
    /// to `to` and `fee` to `treasury`.
    function payWithAuthorization(
        address from,
        address token,
        address to,
        uint256 total,
        uint256 fee,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata authSignature
    ) external nonReentrant onlyRelayer whenNotPaused {
        if (from == address(0) || to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert InvalidDestination();
        _checkAuthPayment(token, total, fee);

        emit Paid(from, to, token, total - fee, fee);
        uint256 beforeBal = IERC20(token).balanceOf(address(this));
        bytes32 boundNonce = payIntentNonce(from, token, to, total, fee, nonce);
        _pullWithAuthorization(
            token, from, total, validAfter, validBefore, boundNonce, authSignature, beforeBal
        );
        IERC20(token).safeTransfer(to, total - fee);
        if (fee > 0) IERC20(token).safeTransfer(treasury, fee);
    }

    /// @notice Gasless escrow deposit via EIP-3009 `receiveWithAuthorization`: pulls `total` directly into
    /// escrow from `from` and records `from` as `Deposit.sender` so expired deposits still refund to `from`.
    function depositWithAuthorization(
        address from,
        address token,
        uint256 total,
        uint256 fee,
        bytes32 recipient,
        uint256 refundDelay,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata authSignature
    ) external nonReentrant onlyRelayer whenNotPaused returns (uint256 depositId) {
        DepositAuthIntent memory intent =
            DepositAuthIntent(from, token, total, fee, recipient, refundDelay, nonce);
        if (intent.from == address(0)) revert ZeroAddress();
        _checkAuthPayment(intent.token, intent.total, intent.fee);
        if (intent.recipient == bytes32(0)) revert ZeroRecipient();
        if (intent.refundDelay < MIN_REFUND_DELAY || intent.refundDelay > MAX_REFUND_DELAY) {
            revert RefundDelayOutOfRange(intent.refundDelay);
        }

        _deposits[++depositCount] = Deposit({
            sender: intent.from,
            // forge-lint: disable-next-line(unsafe-typecast) -- uint64 seconds last ~584 billion years
            createdAt: uint64(block.timestamp),
            status: Status.Held,
            token: intent.token,
            // forge-lint: disable-next-line(unsafe-typecast) -- at most 30 days later, as above
            refundAt: uint64(block.timestamp + intent.refundDelay),
            amount: intent.total - intent.fee,
            fee: intent.fee,
            recipient: intent.recipient
        });

        emit Deposited(
            depositCount,
            intent.from,
            intent.token,
            intent.total - intent.fee,
            intent.fee,
            intent.recipient,
            block.timestamp + intent.refundDelay
        );
        _pullWithAuthorization(
            intent.token,
            intent.from,
            intent.total,
            validAfter,
            validBefore,
            _depositIntentNonce(intent),
            authSignature,
            IERC20(intent.token).balanceOf(address(this))
        );
        depositId = depositCount;
    }

    /// @notice Release a deposit to `to` using a claim signed by the backend. Anyone may submit it.
    function claim(
        uint256 depositId,
        bytes32 recipient,
        address to,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant whenNotPaused {
        Deposit storage d = _deposits[depositId];
        if (d.status != Status.Held) revert NotHeld(depositId);
        // Time checks only gate a 15-minute signature and a window of at least a day; seconds of drift do
        // not matter.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert ClaimExpired(deadline);
        // Claims stop when refunds start, so a claim can never race a refund.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= d.refundAt) revert ClaimWindowClosed(depositId);
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert InvalidDestination();
        if (recipient != d.recipient) revert RecipientMismatch();
        if (ECDSA.recover(_claimDigest(depositId, recipient, to, deadline), signature) != claimSigner) {
            revert InvalidSigner();
        }

        d.status = Status.Claimed;
        // The only call above is the ecrecover precompile, which cannot re-enter.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Claimed(depositId, to);
        IERC20(d.token).safeTransfer(to, d.amount);
        if (d.fee > 0) IERC20(d.token).safeTransfer(treasury, d.fee);
    }

    /// @notice Return an unclaimed deposit to its sender once its refund time has come.
    /// Anyone may call it, including while the contract is paused.
    function refund(uint256 depositId) external nonReentrant {
        Deposit storage d = _deposits[depositId];
        if (d.status != Status.Held) revert NotHeld(depositId);
        uint256 availableAt = d.refundAt;
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < availableAt) revert RefundTooEarly(depositId, availableAt);

        d.status = Status.Refunded;
        emit Refunded(depositId, d.sender);
        IERC20(d.token).safeTransfer(d.sender, d.amount + d.fee);
    }

    function getDeposit(uint256 depositId) external view returns (Deposit memory) {
        return _deposits[depositId];
    }

    /// @notice The EIP-712 digest the claim signer signs, for off-chain tooling and tests.
    function claimDigest(uint256 depositId, bytes32 recipient, address to, uint256 deadline)
        external
        view
        returns (bytes32)
    {
        return _claimDigest(depositId, recipient, to, deadline);
    }

    /// @notice EIP-3009 nonce bound to the exact payment intent; callers pass the salt as `nonce`.
    function payIntentNonce(address from, address token, address to, uint256 total, uint256 fee, bytes32 salt)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(PAY_INTENT_TYPEHASH, address(this), block.chainid, from, token, to, total, fee, salt)
        );
    }

    /// @notice EIP-3009 nonce bound to the exact deposit intent; callers pass the salt as `nonce`.
    function depositIntentNonce(
        address from,
        address token,
        uint256 total,
        uint256 fee,
        bytes32 recipient,
        uint256 refundDelay,
        bytes32 salt
    ) public view returns (bytes32) {
        return _depositIntentNonce(DepositAuthIntent(from, token, total, fee, recipient, refundDelay, salt));
    }

    function _depositIntentNonce(DepositAuthIntent memory intent) private view returns (bytes32) {
        return keccak256(
            abi.encode(
                DEPOSIT_INTENT_TYPEHASH,
                address(this),
                block.chainid,
                intent.from,
                intent.token,
                intent.total,
                intent.fee,
                intent.recipient,
                intent.refundDelay,
                intent.salt
            )
        );
    }

    // Admin: an EOA on testnet; a multisig behind a timelock before mainnet.

    function setClaimSigner(address newSigner) external onlyOwner {
        _setClaimSigner(newSigner);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        _setTreasury(newTreasury);
    }

    function setRelayer(address relayer, bool allowed) external onlyOwner {
        if (relayer == address(0)) revert ZeroAddress();
        // forge-lint: disable-next-line(missing-events-access-control) -- RelayerUpdated is emitted immediately below.
        isRelayer[relayer] = allowed;
        emit RelayerUpdated(relayer, allowed);
    }

    function setTokenAllowed(address token, bool allowed) external onlyOwner {
        _setTokenAllowed(token, allowed);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Disabled so a paused escrow can never become permanently unrecoverable.
    function renounceOwnership() public pure override {
        revert RenounceOwnershipDisabled();
    }

    function _claimDigest(uint256 depositId, bytes32 recipient, address to, uint256 deadline)
        private
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, depositId, recipient, to, deadline)));
    }

    function _setClaimSigner(address newSigner) private {
        if (newSigner == address(0)) revert ZeroAddress();
        emit ClaimSignerUpdated(claimSigner, newSigner);
        claimSigner = newSigner;
    }

    function _checkPayment(address token, uint256 total, uint256 fee) private view {
        if (!isTokenAllowed[token]) revert TokenNotAllowed(token);
        if (total == 0) revert ZeroAmount();
        uint256 maxFee = (total * MAX_FEE_BPS) / 10_000;
        if (fee > maxFee) revert FeeTooHigh(fee, maxFee);
    }

    function _checkAuthPayment(address token, uint256 total, uint256 fee) private view {
        if (!isTokenAllowed[token]) revert TokenNotAllowed(token);
        if (total == 0) revert ZeroAmount();
        uint256 rawMax = (total * MAX_FEE_BPS) / 10_000 + MAX_AUTH_GAS_FEE;
        uint256 maxFee = rawMax >= total ? total - 1 : rawMax;
        if (fee > maxFee) revert FeeTooHigh(fee, maxFee);
    }

    function _pullWithAuthorization(
        address token,
        address from,
        uint256 total,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata authSignature,
        uint256 beforeBal
    ) private {
        if (authSignature.length != 65) revert InvalidAuthSignatureLength();
        bytes32 r = bytes32(authSignature[0:32]);
        bytes32 s = bytes32(authSignature[32:64]);
        uint8 v = uint8(authSignature[64]);
        if (v < 27) v += 27;

        IEIP3009(token)
            .receiveWithAuthorization(from, address(this), total, validAfter, validBefore, nonce, v, r, s);
        uint256 received = IERC20(token).balanceOf(address(this)) - beforeBal;
        if (received != total) revert UnexpectedPullAmount(received, total);
    }

    function _setTreasury(address newTreasury) private {
        if (newTreasury == address(0)) revert ZeroAddress();
        if (newTreasury == address(this)) revert InvalidDestination();
        emit TreasuryUpdated(treasury, newTreasury);
        treasury = newTreasury;
    }

    function _setTokenAllowed(address token, bool allowed) private {
        if (token == address(0)) revert ZeroAddress();
        isTokenAllowed[token] = allowed;
        emit TokenAllowed(token, allowed);
    }
}
