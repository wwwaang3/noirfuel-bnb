# NoirFuel BNB — Privacy Architecture & Threat Model

## 1. Core Privacy Guarantee: Breaking CEX-to-BNB Linkability

Funding a fresh BNB Chain (`Chain ID 56`) `0x...` address from a centralized exchange deposits an immutable identity edge on-chain (`CEX Hot Wallet -> Fresh 0x`), allowing clustering heuristics to correlate user activity back to off-chain KYC records.

NoirFuel BNB routes value across four distinct privacy boundaries:

1. **Shielded-First Origin (`NoirZcashWalletAdapter`)**:
   - `noir.address` resolves to `noir.shieldedAddress` (`u1...` Orchard/Unified Address) by default, never exposing the transparent `t1...` address as primary identity.
   - `noir.signAndSendTransaction({ to, amount, memo, fundingSource: 'shielded' })` spends Orchard/Sapling notes inside NoirWallet (`zcash_sendTransaction`) without revealing prior Zcash note graph inputs on the transparent ledger.
2. **Unlinked Session Identity (`signingMode: 'derived'`)**:
   - `noir.signMessage(msg, { signingMode: 'derived' })` derives an app-isolated secp256k1 signing key rather than signing directly with the user's primary transparent UTXO key, preventing off-chain authentication signatures from clustering with on-chain transparent UTXOs.
3. **PCZT Boundary Enforcement (`WalletMethodNotSupportedError`)**:
   - NoirWallet constructs, proves, authorizes, and broadcasts Zcash transactions inside the wallet security boundary (`zcash_sendTransaction`) and intentionally throws `WalletMethodNotSupportedError` when dApps attempt `noir.signTransaction()`. NoirFuel explicitly surfaces and tests this guard rather than attempting external raw transaction assembly.
4. **ZIP-321 Encrypted Memo Hygiene & Address Classification**:
   - `classifyZcashAddress()` audits every recipient (`u1...`/`utest1...` -> `SHIELDED_ORCHARD`, `zs1...`/`ztestsapling1...` -> `SHIELDED_SAPLING`, `t1.../t3.../tm...` -> `TRANSPARENT_LEAK_WARNING`).
   - `encodeZip321()` enforces strict unpadded Base64URL memo encoding (`<= 512` UTF-8 bytes) and **refuses** to attach encrypted memos to transparent `t1`/`t3` addresses because transparent outputs carry no encrypted memo field.
5. **On-Chain Atomic Gas Voucher Privacy (`contracts/NoirGasVoucherEscrow.sol`)**:
   - Locks sponsor BNB gas via `commitVoucher(commitment, complianceHash, expiresAt, attestor)` where `commitment = keccak256(abi.encode(nullifierHash, recipient, quoteHash, salt))` hides the fresh `0x` recipient off-chain until redemption and never stores plaintext ZEC addresses, ZIP-321 memos, or ZEC amounts on-chain.
   - `redeemVoucherBySig()` accepts third-party relayer submission using EIP-712 typed-data signatures (`REDEEM_RECEIPT_TYPEHASH`), enforces one-time replay-safe `nullifierUsed[nullifier]`, monotonically increments `attestorNonces[attestor]`, caps relayer fees at `500 bps` (`5%`), and binds `complianceHash = keccak256(abi.encode(quoteHash, viewingKeyCommitment, policyDigest, disclosureSalt))` for optional auditor selective disclosure via `verifyComplianceDisclosure()`.
   - Local Hardhat test coverage (`26/26` passing) validates all revert paths (including low-`s` malleability, compact 64B & invalid `v` sigs, cross-chain/cross-contract replay, reentrancy, reverting relayer, force-fed BNB, `InvalidAttestor`, and sponsor-only `refundExpiredVoucherTo` rescue); **zero mainnet/testnet contract deployments** are executed (`$0.00` wallet spend).

## 2. Cross-Chain Settlement Constraint (1Click & RHEA Protocol)

Cross-chain intent protocols (`1click.chaindefuser.com/v0` and `@rhea-finance/zcash-wallet-adapter/aggregation`) currently require a mainnet transparent Zcash address (`t1...` / `t3...`) for:
- `refundTo` when bridging `ZEC -> BNB / BSC USDT`
- `recipient` when bridging `BSC USDT -> ZEC`

NoirFuel BNB handles this boundary explicitly without misleading users:
- **Outbound (`ZEC -> BNB`)**: The ZEC input is spent from `fundingSource: 'shielded'` (preserving shielded pool sender privacy), while `refundTo` binds the wallet's `transparentAddress` strictly for solver fallback recovery.
- **Inbound (`BSC USDT -> ZEC`)**: `resolveBridgeZecSettlementAddress()` routes 1Click settlement through the transparent `t1...` relay address and flags `autoShieldRequired: true` so the user shields received notes into `u1...` via `noir.shieldFunds()` (`zcash_shieldFunds`).

## 3. Data Flow Diagram

```text
[NoirWallet Orchard Pool u1...]
        │  (1) fundingSource: 'shielded' + derived identity auth
        ▼
[1Click Solver Deposit Address (t1...)]
        │  (2) Ed25519 attested dry/live solver intent
        ▼
[Fresh BNB Chain 0x... Recipient]
        │  (3) viem live Chain 56 RPC verifies gas price & runway
        ▼
  ~90,000+ PancakeSwap Swaps / ~249,000+ BEP-20 Transfers (Zero CEX KYC Edge)
```

## 4. Residual Considerations & Operational Best Practices

- **Amount Correlation**: Fixed round-number cross-chain amounts (e.g., `0.1000 ZEC` -> `0.1488 BNB`) within tight time windows can still allow coarse timing/value correlation across public ZEC deposit and BSC settlement legs. Splitting or adding randomized timing buffers mitigates timing correlation.
- **RPC Metadata**: Standard public JSON-RPC endpoints (`bsc-dataseed.bnbchain.org`) observe the caller's IP when polling balances (`eth_getBalance`). Privacy-sensitive deployments should route RPC calls over Tor, VPN, or a self-hosted BSC node.
- **Sandbox vs Extension Boundary**: When `window.noirwallet.zcash` is absent, NoirFuel's `installNoirSandboxProvider()` explicitly identifies every signature and txid as `spec-sandbox-provider` and never fabricates real blockchain transaction hashes.
