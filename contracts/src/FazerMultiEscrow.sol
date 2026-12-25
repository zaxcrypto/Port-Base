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

/// @title FazerMultiEscrow
/// @notice Multi-asset successor of DotsPayEscrow with the same audited semantics: `pay` sends to a
/// recipient already on Fazer, `deposit` holds funds for a social account that has no Fazer profile yet,
/// the backend signs an EIP-712 claim after proving account ownership (and checking any sender-set claim
/// password off-chain), anyone may submit that claim, and unclaimed deposits go back to the sender once
/// their refund time arrives.
/// @dev What is new: any allowed asset. `address(0)` is native ETH (sent as `msg.value`); every other
/// allowed token is an ERC-20 moved with SafeERC20. ERC-20 deposits are credited with the balance
/// actually received (`balanceAfter - balanceBefore`), so a fee-on-transfer token can never leave the
/// escrow owing more than it holds. Event signatures, `getDeposit`, `claim`, `refund` and every selector
/// match DotsPayEscrow, so off-chain indexing and relaying are unchanged; only the EIP-712 domain name
/// differs (`FazerMultiEscrow`), and the domain also binds chain ID and this contract's address, so a
/// claim signed for one deployment or chain can never be replayed on another.
/// @dev Fees are deducted: the sender pays `total`, the recipient gets `total - fee` (of what was
/// received). A deposit's fee stays in escrow with it and goes to the treasury on claim, or back to the
/// sender on refund. Standard sends cap fees at `MAX_FEE_BPS` (1%), while EIP-3009 gasless auth sends
/// allow up to `1% + MAX_AUTH_GAS_FEE` (`0.10 USDC`, assuming 6-decimal USDC). `fee = 0` is
/// intentionally supported for sponsored, free, and testnet flows. Only standard ERC-20 tokens
/// (non-rebasing, non-fee-on-transfer) are intended to be allow-listed. Refunds keep working while
/// paused, and failed native ETH refunds fall back to `pendingNativeWithdrawals`.
/// @dev Passwords are not on-chain: the backend refuses to sign a claim until the claimer proves the
/// password (scrypt + lockout), exactly as with DotsPayEscrow.
contract FazerMultiEscrow is EIP712, Ownable2Step, Pausable, ReentrancyGuard {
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
        /// @notice What the recipient receives on claim (the amount received minus the fee).
        uint256 amount;
        /// @notice Goes to the treasury on claim, back to the sender on refund.
        uint256 fee;
        bytes32 recipient;
    }

    /// @notice The `token` value that means native ETH.
    address public constant NATIVE = address(0);

    /// @notice Shortest and longest time a sender can give the recipient to claim before a refund opens.
    uint256 public constant MIN_REFUND_DELAY = 1 days;
    uint256 public constant MAX_REFUND_DELAY = 30 days;

    /// @notice Highest fee the contract accepts, in basis points of the amount received: 1%.
    uint256 public constant MAX_FEE_BPS = 100;
    /// @notice Flat gas-recovery allowance on EIP-3009 sends (6-decimal USDC): 0.10 USDC.
    uint256 public constant MAX_AUTH_GAS_FEE = 100_000;

    bytes32 public constant CLAIM_TYPEHASH =
        keccak256("Claim(uint256 depositId,bytes32 recipient,address to,uint256 deadline)");
    // The intent typehashes keep DotsPayEscrow's strings so the existing EIP-3009 nonce helpers apply as-is.
    bytes32 public constant PAY_INTENT_TYPEHASH = keccak256(
        "DotsPayIntent(address escrow,uint256 chainId,address from,address token,address to,uint256 total,uint256 fee,bytes32 salt)"
    );
    bytes32 public constant DEPOSIT_INTENT_TYPEHASH = keccak256(
        "DotsDepositIntent(address escrow,uint256 chainId,address from,address token,uint256 total,uint256 fee,bytes32 recipient,uint256 refundDelay,bytes32 salt)"
    );

    /// @notice Backend key that signs claims after checking account ownership.
    address public claimSigner;

    /// @notice Receives Fazer fees.
    address public treasury;

    /// @notice Assets that can be deposited; `NATIVE` (address(0)) is ETH.
    mapping(address token => bool allowed) public isTokenAllowed;

    /// @notice Backend relayers allowed to execute user-signed EIP-3009 intents.
    mapping(address => bool) public isRelayer;

    /// @notice Number of deposits made; deposit IDs run from 1 to this value.
    uint256 public depositCount;

    /// @notice Per asset: everything currently held for unclaimed deposits (amount + fee). The escrow's
    /// balance of that asset can never be lower.
    mapping(address token => uint256 held) public heldTotal;

    /// @notice Native ETH owed to recipients whose direct refund transfer reverted (e.g., smart contract
    /// wallets without a payable receive/fallback function). Pullable via `withdrawPendingNative`.
    mapping(address recipient => uint256 amount) public pendingNativeWithdrawals;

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
    event NativeWithdrawalPending(address indexed recipient, uint256 amount);
    event PendingNativeWithdrawn(address indexed recipient, address indexed to, uint256 amount);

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
    error NativeValueMismatch(uint256 sent, uint256 expected);
    error UnexpectedNativeValue(uint256 sent);
    error NativeNotSupported();
    error NativeTransferFailed(address to);
    error RenounceOwnershipDisabled();
    error InvalidDestination();

    modifier onlyRelayer() {
        if (!isRelayer[msg.sender]) revert UnauthorizedRelayer(msg.sender);
        _;
    }

    constructor(
        address initialOwner,
        address initialClaimSigner,
        address initialTreasury,
        address[] memory initialTokens
    ) EIP712("FazerMultiEscrow", "1") Ownable(initialOwner) {
        isRelayer[initialOwner] = true;
        emit RelayerUpdated(initialOwner, true);
        _setClaimSigner(initialClaimSigner);
        _setTreasury(initialTreasury);
        for (uint256 i = 0; i < initialTokens.length; i++) {
            _setTokenAllowed(initialTokens[i], true);
        }
    }

    /// @notice Pay `to`, who is already on Fazer: they get what was received minus `fee` and the
    /// treasury gets `fee`. For native ETH send `total` as `msg.value`.
    function pay(address token, address to, uint256 total, uint256 fee)
        external
        payable
        nonReentrant
        whenNotPaused
    {
        if (!isTokenAllowed[token]) revert TokenNotAllowed(token);
        if (total == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert InvalidDestination();
        uint256 received = _pullIn(token, total);
        _checkFee(received, fee);

        emit Paid(msg.sender, to, token, received - fee, fee);
        _sendOut(token, to, received - fee);
        if (fee > 0) _sendOutFee(token, treasury, fee);
    }

    /// @notice Lock `total` of `token` for the account behind `recipient`; `fee` of what is received is
    /// the Fazer fee. The recipient can claim until `refundDelay` seconds from now; after that only a
    /// refund is possible. For native ETH send `total` as `msg.value`.
    function deposit(address token, uint256 total, uint256 fee, bytes32 recipient, uint256 refundDelay)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint256 depositId)
    {
        if (!isTokenAllowed[token]) revert TokenNotAllowed(token);
        if (total == 0) revert ZeroAmount();
        if (recipient == bytes32(0)) revert ZeroRecipient();
        if (refundDelay < MIN_REFUND_DELAY || refundDelay > MAX_REFUND_DELAY) {
            revert RefundDelayOutOfRange(refundDelay);
        }

        uint256 received = _pullIn(token, total);
        _checkFee(received, fee);
        depositId = _record(msg.sender, token, received, fee, recipient, refundDelay);
    }

    /// @notice Gasless direct payment via EIP-3009 `receiveWithAuthorization` (ERC-20 only).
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

    /// @notice Gasless escrow deposit via EIP-3009 `receiveWithAuthorization` (ERC-20 only); records
    /// `from` as `Deposit.sender` so expired deposits still refund to `from`.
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
        depositId = _record(
            intent.from, intent.token, intent.total, intent.fee, intent.recipient, intent.refundDelay
        );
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
        address token = d.token;
        uint256 amount = d.amount;
        uint256 fee = d.fee;
        heldTotal[token] -= amount + fee;
        emit Claimed(depositId, to);
        _sendOut(token, to, amount);
        if (fee > 0) _sendOutFee(token, treasury, fee);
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
        address token = d.token;
        uint256 total = d.amount + d.fee;
        heldTotal[token] -= total;
        emit Refunded(depositId, d.sender);
        if (token == NATIVE) {
            _sendNativeRefundOrPending(d.sender, total);
        } else {
            _sendOut(token, d.sender, total);
        }
    }

    /// @notice Pull native ETH credited after a reverting direct refund transfer.
    function withdrawPendingNative() external nonReentrant {
        _withdrawPendingNativeTo(msg.sender);
    }

    /// @notice Pull native ETH credited after a reverting direct refund transfer to `to`.
    /// Useful for contract wallets that can call out but cannot receive native ETH directly.
    function withdrawPendingNativeTo(address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (to == address(this)) revert InvalidDestination();
        _withdrawPendingNativeTo(to);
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

    // Admin: an EOA at first; a multisig behind a timelock before real volume.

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

    /// @notice Allow or stop an asset for new deposits and payments. `address(0)` is native ETH.
    /// Stopping an asset never strands held deposits: claims and refunds ignore the allow-list.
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

    /// @dev Takes `total` of `token` from the caller and returns what actually arrived.
    function _pullIn(address token, uint256 total) private returns (uint256 received) {
        if (token == NATIVE) {
            if (msg.value != total) revert NativeValueMismatch(msg.value, total);
            return total;
        }
        if (msg.value != 0) revert UnexpectedNativeValue(msg.value);
        uint256 beforeBal = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), total);
        received = IERC20(token).balanceOf(address(this)) - beforeBal;
        if (received == 0) revert ZeroAmount();
    }

    function _sendOut(address token, address to, uint256 amount) private {
        if (amount == 0) return;
        if (token == NATIVE) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert NativeTransferFailed(to);
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    function _sendOutFee(address token, address to, uint256 amount) private {
        if (amount == 0) return;
        if (token == NATIVE) {
            _sendNativeRefundOrPending(to, amount);
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    function _sendNativeRefundOrPending(address recipient, uint256 amount) private {
        if (amount == 0) return;
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) {
            pendingNativeWithdrawals[recipient] += amount;
            emit NativeWithdrawalPending(recipient, amount);
        }
    }

    function _withdrawPendingNativeTo(address to) private {
        uint256 amount = pendingNativeWithdrawals[msg.sender];
        if (amount == 0) revert ZeroAmount();
        // CEI: clear pending balance before external native transfer.
        pendingNativeWithdrawals[msg.sender] = 0;
        emit PendingNativeWithdrawn(msg.sender, to, amount);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert NativeTransferFailed(to);
    }

    function _record(
        address sender,
        address token,
        uint256 total,
        uint256 fee,
        bytes32 recipient,
        uint256 refundDelay
    ) private returns (uint256 depositId) {
        uint256 refundAt = block.timestamp + refundDelay;
        depositId = ++depositCount;
        heldTotal[token] += total;
        _deposits[depositId] = Deposit({
            sender: sender,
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
        emit Deposited(depositId, sender, token, total - fee, fee, recipient, refundAt);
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

    function _setTreasury(address newTreasury) private {
        if (newTreasury == address(0)) revert ZeroAddress();
        if (newTreasury == address(this)) revert InvalidDestination();
        emit TreasuryUpdated(treasury, newTreasury);
        treasury = newTreasury;
    }

    function _setTokenAllowed(address token, bool allowed) private {
        isTokenAllowed[token] = allowed;
        emit TokenAllowed(token, allowed);
    }

    function _checkFee(uint256 received, uint256 fee) private pure {
        uint256 maxFee = (received * MAX_FEE_BPS) / 10_000;
        if (fee > maxFee) revert FeeTooHigh(fee, maxFee);
    }

    function _checkAuthPayment(address token, uint256 total, uint256 fee) private view {
        if (token == NATIVE) revert NativeNotSupported();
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
}
