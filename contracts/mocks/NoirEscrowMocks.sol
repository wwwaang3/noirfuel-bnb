// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

interface INoirGasVoucherEscrow {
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

    function commitVoucher(
        bytes32 commitment,
        bytes32 complianceHash,
        uint64 expiresAt,
        address attestor
    ) external payable;

    function redeemVoucherBySig(
        RedeemReceipt calldata receipt,
        bytes calldata signature
    ) external;

    function refundExpiredVoucher(bytes32 commitment) external;

    function refundExpiredVoucherTo(
        bytes32 commitment,
        address payable receiver
    ) external;
}

/// @dev Local Hardhat test fixtures only — never deployed to any live network.
contract RevertingReceiver {
    error Rejected();

    receive() external payable {
        revert Rejected();
    }

    function relayRedeem(
        INoirGasVoucherEscrow escrow,
        INoirGasVoucherEscrow.RedeemReceipt calldata receipt,
        bytes calldata signature
    ) external {
        escrow.redeemVoucherBySig(receipt, signature);
    }

    function commit(
        INoirGasVoucherEscrow escrow,
        bytes32 commitment,
        bytes32 complianceHash,
        uint64 expiresAt,
        address attestor
    ) external payable {
        escrow.commitVoucher{ value: msg.value }(commitment, complianceHash, expiresAt, attestor);
    }

    function callRefundTo(
        INoirGasVoucherEscrow escrow,
        bytes32 commitment,
        address payable receiver
    ) external {
        escrow.refundExpiredVoucherTo(commitment, receiver);
    }
}

/// @dev Attempts reentrancy into redeemVoucherBySig on native BNB payout.
contract ReentrantRedeemAttacker {
    INoirGasVoucherEscrow public immutable escrow;
    INoirGasVoucherEscrow.RedeemReceipt private _receipt;
    bytes private _sig;
    bool public armed;
    bool public reenterAttempted;
    bool public reenterSucceeded;

    constructor(INoirGasVoucherEscrow _escrow) {
        escrow = _escrow;
    }

    function arm(
        INoirGasVoucherEscrow.RedeemReceipt calldata receipt,
        bytes calldata sig
    ) external {
        _receipt = receipt;
        _sig = sig;
        armed = true;
    }

    receive() external payable {
        if (armed && !reenterAttempted) {
            reenterAttempted = true;
            armed = false;
            try escrow.redeemVoucherBySig(_receipt, _sig) {
                reenterSucceeded = true;
            } catch {
                reenterSucceeded = false;
            }
        }
    }
}

/// @dev Attempts reentrancy into refundExpiredVoucher on native BNB refund.
contract ReentrantRefundAttacker {
    INoirGasVoucherEscrow public immutable escrow;
    bytes32 public targetCommitment;
    bool public armed;
    bool public reenterAttempted;
    bool public reenterSucceeded;

    constructor(INoirGasVoucherEscrow _escrow) {
        escrow = _escrow;
    }

    function commit(
        bytes32 commitment,
        bytes32 complianceHash,
        uint64 expiresAt,
        address attestor
    ) external payable {
        targetCommitment = commitment;
        armed = true;
        escrow.commitVoucher{ value: msg.value }(commitment, complianceHash, expiresAt, attestor);
    }

    receive() external payable {
        if (armed && !reenterAttempted) {
            reenterAttempted = true;
            armed = false;
            try escrow.refundExpiredVoucher(targetCommitment) {
                reenterSucceeded = true;
            } catch {
                reenterSucceeded = false;
            }
        }
    }
}
