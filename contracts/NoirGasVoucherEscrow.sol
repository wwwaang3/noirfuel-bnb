// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import { EIP712 } from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import { ECDSA } from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title NoirGasVoucherEscrow
/// @notice Privacy-preserving atomic gas-voucher escrow pairing shielded ZEC
///         settlements (via NoirWallet + 1Click solver quotes) with relayer-agnostic
///         EIP-712 redemptions on BNB Chain.
/// @dev Privacy & security invariants:
///      - Zero plaintext Zcash addresses (u1.../zs1.../t1...), ZIP-321 memos, or
///        ZEC amounts are stored on-chain.
///      - Recipient `0x` address stays hidden inside `commitment` until redemption.
///      - Each voucher binds a unique replay-safe `nullifier` preimage (`nullifierHash`),
///        monotonically increasing per-attestor EIP-712 nonce, expiry refund path, and
///        a selective compliance disclosure digest (`complianceHash`).
///      - Intentionally immutable & ownerless (no admin/pause/upgrade keys) and native-BNB
///        only (no ERC-20 / fee-on-transfer paths; accounting uses `v.amountWei`, never
///        `address(this).balance`, so force-sent BNB cannot skew payouts).
///      - Open-relayer note: when `relayerFeeWei > 0`, any caller submitting a valid
///        signed receipt receives the relayer fee (by design for relayer-agnostic
///        settlement; use `relayerFeeWei = 0` or private relay bundles to prevent MEV racing).
///      - Commitment-squatting note: sponsors should generate fresh 256-bit random `salt`
///        values and re-derive a new commitment if an un-committed hash is frontrun in mempool.
contract NoirGasVoucherEscrow is EIP712, ReentrancyGuard {
    using ECDSA for bytes32;

    enum VoucherStatus {
        None,
        Committed,
        Redeemed,
        Refunded
    }

    struct Voucher {
        bytes32 commitment;
        bytes32 complianceHash;
        address sponsor;
        address attestor;
        uint128 amountWei;
        uint64 committedAt;
        uint64 expiresAt;
        VoucherStatus status;
    }

    struct RedeemReceipt {
        bytes32 commitment;
        bytes32 nullifier;
        address recipient;
        bytes32 quoteHash;
        bytes32 salt;
        bytes32 complianceHash;
        uint256 relayerFeeWei;
        uint256 deadline;
        uint256 nonce;
    }

    bytes32 public constant REDEEM_RECEIPT_TYPEHASH = keccak256(
        "RedeemReceipt(bytes32 commitment,bytes32 nullifier,address recipient,bytes32 quoteHash,bytes32 salt,bytes32 complianceHash,uint256 relayerFeeWei,uint256 deadline,uint256 nonce)"
    );

    uint64 public constant MIN_TTL = 5 minutes;
    uint64 public constant MAX_TTL = 30 days;
    uint256 public constant MAX_RELAYER_FEE_BPS = 500; // 5.00% ceiling on relayer gas fee

    mapping(bytes32 => Voucher) private _vouchers;
    mapping(bytes32 => bool) public nullifierUsed;
    mapping(address => uint256) public attestorNonces;

    uint256 public totalCommittedCount;
    uint256 public totalRedeemedCount;
    uint256 public totalRefundedCount;

    event VoucherCommitted(
        bytes32 indexed commitment,
        address indexed sponsor,
        address indexed attestor,
        uint256 amountWei,
        uint64 expiresAt,
        bytes32 complianceHash
    );

    event VoucherRedeemed(
        bytes32 indexed commitment,
        bytes32 indexed nullifierHash,
        address indexed recipient,
        uint256 recipientPayoutWei,
        uint256 relayerFeeWei,
        address relayer,
        bytes32 complianceHash
    );

    event VoucherRefunded(
        bytes32 indexed commitment,
        address indexed sponsor,
        uint256 amountWei
    );

    error ZeroValue();
    error ValueTooLarge();
    error InvalidCommitment();
    error InvalidComplianceHash();
    error InvalidExpiry();
    error VoucherAlreadyExists();
    error VoucherNotFound();
    error VoucherNotCommitted(VoucherStatus currentStatus);
    error VoucherExpired();
    error VoucherNotExpired(uint64 expiresAt, uint256 currentTimestamp);
    error InvalidRecipient();
    error InvalidNullifier();
    error NullifierAlreadyUsed();
    error CommitmentMismatch();
    error ComplianceHashMismatch();
    error RelayerFeeTooHigh();
    error SignatureExpired();
    error InvalidNonce(uint256 expected, uint256 provided);
    error InvalidSignature();
    error InvalidAttestor();
    error UnauthorizedSponsor();
    error NativeTransferFailed();

    constructor() EIP712("NoirGasVoucherEscrow", "1") {}

    /// @notice Computes the opaque commitment binding a hidden recipient and nullifier preimage.
    function computeCommitment(
        bytes32 nullifierHash,
        address recipient,
        bytes32 quoteHash,
        bytes32 salt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(nullifierHash, recipient, quoteHash, salt));
    }

    /// @notice Computes the selective compliance disclosure digest without exposing plaintext metadata.
    function computeComplianceHash(
        bytes32 quoteHash,
        bytes32 viewingKeyCommitment,
        bytes32 policyDigest,
        bytes32 disclosureSalt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(quoteHash, viewingKeyCommitment, policyDigest, disclosureSalt));
    }

    /// @notice Locks native BNB gas funds against an opaque commitment and compliance hash.
    /// @param commitment Keccak256 preimage commitment binding `(nullifierHash, recipient, quoteHash, salt)`.
    /// @param complianceHash Salted selective-disclosure commitment for optional auditor verification.
    /// @param expiresAt Unix timestamp after which funds can be refunded to `msg.sender`.
    /// @param attestor Optional EIP-712 signer key (e.g., isolated derived session key); defaults to `msg.sender`.
    function commitVoucher(
        bytes32 commitment,
        bytes32 complianceHash,
        uint64 expiresAt,
        address attestor
    ) external payable {
        if (msg.value == 0) revert ZeroValue();
        if (msg.value > type(uint128).max) revert ValueTooLarge();
        if (commitment == bytes32(0)) revert InvalidCommitment();
        if (complianceHash == bytes32(0)) revert InvalidComplianceHash();
        if (
            expiresAt < block.timestamp + MIN_TTL ||
            expiresAt > block.timestamp + MAX_TTL
        ) {
            revert InvalidExpiry();
        }
        if (_vouchers[commitment].status != VoucherStatus.None) {
            revert VoucherAlreadyExists();
        }

        if (attestor == address(this)) revert InvalidAttestor();
        address resolvedAttestor = attestor == address(0) ? msg.sender : attestor;

        _vouchers[commitment] = Voucher({
            commitment: commitment,
            complianceHash: complianceHash,
            sponsor: msg.sender,
            attestor: resolvedAttestor,
            amountWei: uint128(msg.value),
            committedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            status: VoucherStatus.Committed
        });

        unchecked {
            totalCommittedCount++;
        }

        emit VoucherCommitted(
            commitment,
            msg.sender,
            resolvedAttestor,
            msg.value,
            expiresAt,
            complianceHash
        );
    }

    /// @notice Redeems a committed voucher to a fresh BNB `0x` address using an EIP-712 attestor signature.
    /// @dev Callable by any third-party relayer so fresh recipient wallets require zero pre-existing gas.
    function redeemVoucherBySig(
        RedeemReceipt calldata receipt,
        bytes calldata signature
    ) external nonReentrant {
        if (block.timestamp > receipt.deadline) revert SignatureExpired();
        if (receipt.recipient == address(0)) revert InvalidRecipient();
        if (receipt.nullifier == bytes32(0)) revert InvalidNullifier();

        Voucher storage v = _vouchers[receipt.commitment];
        if (v.status == VoucherStatus.None) revert VoucherNotFound();
        if (v.status != VoucherStatus.Committed) revert VoucherNotCommitted(v.status);
        if (block.timestamp >= v.expiresAt) revert VoucherExpired();
        if (nullifierUsed[receipt.nullifier]) revert NullifierAlreadyUsed();
        if (receipt.complianceHash != v.complianceHash) revert ComplianceHashMismatch();

        uint256 maxFee = (uint256(v.amountWei) * MAX_RELAYER_FEE_BPS) / 10_000;
        if (receipt.relayerFeeWei > maxFee) revert RelayerFeeTooHigh();

        bytes32 nullifierHash = keccak256(abi.encode(receipt.nullifier));
        bytes32 expectedCommitment = computeCommitment(
            nullifierHash,
            receipt.recipient,
            receipt.quoteHash,
            receipt.salt
        );
        if (expectedCommitment != receipt.commitment) revert CommitmentMismatch();

        uint256 expectedNonce = attestorNonces[v.attestor];
        if (receipt.nonce != expectedNonce) {
            revert InvalidNonce(expectedNonce, receipt.nonce);
        }

        bytes32 structHash = keccak256(
            abi.encode(
                REDEEM_RECEIPT_TYPEHASH,
                receipt.commitment,
                receipt.nullifier,
                receipt.recipient,
                receipt.quoteHash,
                receipt.salt,
                receipt.complianceHash,
                receipt.relayerFeeWei,
                receipt.deadline,
                receipt.nonce
            )
        );
        address recovered = _hashTypedDataV4(structHash).recover(signature);
        if (recovered != v.attestor) revert InvalidSignature();

        v.status = VoucherStatus.Redeemed;
        nullifierUsed[receipt.nullifier] = true;
        attestorNonces[v.attestor] = expectedNonce + 1;

        unchecked {
            totalRedeemedCount++;
        }

        uint256 payoutWei = uint256(v.amountWei) - receipt.relayerFeeWei;

        _sendNative(receipt.recipient, payoutWei);
        if (receipt.relayerFeeWei > 0) {
            _sendNative(msg.sender, receipt.relayerFeeWei);
        }

        emit VoucherRedeemed(
            receipt.commitment,
            nullifierHash,
            receipt.recipient,
            payoutWei,
            receipt.relayerFeeWei,
            msg.sender,
            receipt.complianceHash
        );
    }

    /// @notice Refunds an expired, unredeemed voucher back to its original sponsor.
    /// @dev Permissionless trigger strictly returns funds to `v.sponsor` to avoid key-loss lockups.
    function refundExpiredVoucher(bytes32 commitment) external nonReentrant {
        _refundExpiredVoucher(commitment, address(0), false);
    }

    /// @notice Allows the original sponsor to refund an expired voucher to a chosen receiver.
    /// @dev Prevents permanent fund lockup if `v.sponsor` is a smart contract that rejects plain BNB transfers.
    function refundExpiredVoucherTo(
        bytes32 commitment,
        address payable receiver
    ) external nonReentrant {
        if (receiver == address(0)) revert InvalidRecipient();
        _refundExpiredVoucher(commitment, receiver, true);
    }

    function _refundExpiredVoucher(
        bytes32 commitment,
        address receiverOverride,
        bool requireSponsorCaller
    ) private {
        Voucher storage v = _vouchers[commitment];
        if (v.status == VoucherStatus.None) revert VoucherNotFound();
        if (v.status != VoucherStatus.Committed) revert VoucherNotCommitted(v.status);
        if (requireSponsorCaller && msg.sender != v.sponsor) revert UnauthorizedSponsor();
        if (block.timestamp < v.expiresAt) {
            revert VoucherNotExpired(v.expiresAt, block.timestamp);
        }

        uint256 amountWei = uint256(v.amountWei);
        address destination = requireSponsorCaller ? receiverOverride : v.sponsor;
        v.status = VoucherStatus.Refunded;

        unchecked {
            totalRefundedCount++;
        }

        _sendNative(destination, amountWei);

        emit VoucherRefunded(commitment, destination, amountWei);
    }

    /// @notice Verifies a selective compliance disclosure bundle against a stored voucher commitment.
    function verifyComplianceDisclosure(
        bytes32 commitment,
        bytes32 quoteHash,
        bytes32 viewingKeyCommitment,
        bytes32 policyDigest,
        bytes32 disclosureSalt
    ) external view returns (bool) {
        Voucher storage v = _vouchers[commitment];
        if (v.status == VoucherStatus.None) return false;
        bytes32 derived = computeComplianceHash(
            quoteHash,
            viewingKeyCommitment,
            policyDigest,
            disclosureSalt
        );
        return derived == v.complianceHash;
    }

    /// @notice Returns voucher metadata (all privacy-sensitive fields remain opaque hashes).
    function getVoucher(bytes32 commitment) external view returns (Voucher memory) {
        return _vouchers[commitment];
    }

    /// @notice Exposes the EIP-712 domain separator for off-chain wallet and CLI verification.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function _sendNative(address to, uint256 amount) private {
        (bool ok, ) = payable(to).call{ value: amount }("");
        if (!ok) revert NativeTransferFailed();
    }
}
