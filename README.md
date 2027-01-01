# NoirFuel BNB

**Shielded ZEC-to-BNB Chain Gas Funder, ZIP-321 Private Checkout, ZEC-Backed Credit Studio & Atomic EIP-712 Gas Voucher Escrow**

Built for the **$10,000 USD `Shielded Labs × NoirWallet — Bringing ZEC to BNB Chain`** track in the **BNB Privacy Hackathon**.

[![Live Demo](https://img.shields.io/badge/Live%20Studio-GitHub%20Pages-f4b728?style=flat-square)](https://wwwaang3.github.io/noirfuel-bnb/)
[![Demo Video](https://img.shields.io/badge/Demo%20Video-68s%20MP4-10b981?style=flat-square)](https://wwwaang3.github.io/noirfuel-bnb/media/noirfuel_demo.mp4)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

- **Live Demo (GitHub Pages):** https://wwwaang3.github.io/noirfuel-bnb/
- **Narrated Demo Video:** https://wwwaang3.github.io/noirfuel-bnb/media/noirfuel_demo.mp4 ([`media/noirfuel_demo.mp4`](./media/noirfuel_demo.mp4))
- **Repository:** https://github.com/wwwaang3/noirfuel-bnb

![NoirFuel BNB — Shielded ZEC to BNB Gas Funder](./media/01-zec-bnb-funder.jpg)

## Architecture

```mermaid
flowchart LR
    Z["NoirWallet Zcash Adapter<br/>(@rhea-finance/zcash-wallet-adapter)"] -->|"Orchard u1... shielded<br/>or Spec Sandbox"| Q["1Click Intent API<br/>(1click.chaindefuser.com/v0)"]
    Q -->|"Ed25519 attested<br/>dry quote (ZEC -> BNB/USDT)"| F["NoirFuel 4-Tab Studio<br/>& Shared ESM CLI"]
    F -->|"ZIP-321 zcash: URI<br/>+ ISO 18004 QR"| C["Private Checkout &<br/>Bech32m / Base58Check Audit"]
    F -->|"EIP-712 voucher commit<br/>+ nullifier hash"| E["NoirGasVoucherEscrow.sol<br/>(Local Hardhat 26/26)"]
    F -->|"Read-only viem RPC<br/>gas runway (56 / 97)"| B["BNB Smart Chain<br/>Fresh 0x Wallet Gas"]
```

## Overview

Bootstrapping a fresh `0x...` address on BNB Chain normally requires withdrawing BNB from a centralized exchange—creating an immediate KYC-to-wallet linkage—or bridging from an existing public EVM wallet. **NoirFuel BNB** breaks that linkability chain across five verified layers:

1. **Shielded ZEC → BNB Gas Funder**: Connects [`@rhea-finance/zcash-wallet-adapter@0.2.12`](https://www.npmjs.com/package/@rhea-finance/zcash-wallet-adapter) (`WalletStore` + `NoirZcashWalletAdapter`), prioritizes the Orchard `u1...` shielded pool (`fundingSource: 'shielded'`), fetches live `dry: true` quotes from `https://1click.chaindefuser.com/v0/quote` (`ZEC -> BNB Gas`, `ZEC -> BSC USDT`, `BSC USDT -> ZEC`), and probes live **BSC Mainnet (`Chain ID 56`)** RPC via `viem` to compute exact gas runway (`BEP-20 USDT transfers`, `PancakeSwap v3 swaps`, `Contract deploys`).
2. **Companion Atomic Escrow (`contracts/NoirGasVoucherEscrow.sol`)**: Solidity `0.8.27` (`EIP712` + `ReentrancyGuard`, OpenZeppelin `5.6.1`) locking sponsor BNB gas against opaque `keccak256(nullifierHash, recipient, quoteHash, salt)` commitments—supporting relayer-agnostic EIP-712 redemption (`redeemVoucherBySig`, `5%` relayer fee ceiling), replay-safe nullifiers, permissionless expiry refunds (`refundExpiredVoucher`), sponsor-only non-payable contract recovery (`refundExpiredVoucherTo`), `InvalidAttestor` self-attestation guards, and selective compliance disclosure verification (`verifyComplianceDisclosure`) with **zero plaintext ZEC addresses, memos, or recipient addresses stored on-chain prior to redemption**.
3. **ZIP-321 Private Checkout & Address Privacy Audit**: Encodes, parses, and validates **ZIP-321** `zcash:` payment URIs (exact `<= 512` multi-byte UTF-8 byte canonical unpadded Base64URL memos, single & `.1` multi-payment splits, duplicate-param/CRLF/fragment/prototype-pollution/percent-encoding guards, `21,000,000 ZEC` BigInt zatoshi cap), verifies mainnet & testnet Bech32m (`u1...`/`utest1...`), Bech32 (`zs1...`/`ztestsapling1...`), and pure-JS SHA-256 Base58Check (`t1...`/`t3...`/`tm...`/`t2...`) checksums + version prefixes, and renders an ISO/IEC 18004 SVG QR code (`src/qr.mjs`).
4. **ZEC-Backed BNB Credit Desk**: Interactive collateral & LTV (`25%–65%`) simulator anchored to live ZEC/BNB/USDT spot prices, health factor, liquidation thresholds, and a shielded-Noir vs. KYCed-CEX privacy trail matrix.
5. **NoirWallet Adapter & CLI Diagnostics**: Live inspector verifying `derived` identity message signing, RHEA aggregation executor integration (`createNoirZcashExecutor`), `WalletStore.autoConnect()`, the strict `WalletMethodNotSupportedError` PCZT guard on `noir.signTransaction()`, companion escrow metrics, and read-only BSC Mainnet (`56`) / Testnet (`97`) RPC snapshots.

## Verified Architecture Boundaries (`$0.00` Live Wallet Spend)

| Verification Layer | Mode | Evidence / Details |
| --- | --- | --- |
| **NoirWallet SDK** (`@rhea-finance/zcash-wallet-adapter@0.2.12`) | Live NPM SDK + Spec Sandbox | Imports `WalletStore`, `WalletMethodNotSupportedError`, `WalletReadyState`, `NoirZcashWalletAdapter`, `createNoirZcashExecutor`, `createRheaZcashWalletAdapter`, `isTransparentZcashAddress`. When `window.noirwallet.zcash` is absent, `installNoirSandboxProvider()` explicitly flags `spec-sandbox-provider` (zero fabricated tx hashes). |
| **1Click Intent API** (`1click.chaindefuser.com/v0`) | Live Read-Only / `dry: true` | Real ZEC/BNB/USDT/USDC spot prices + `ed25519`-attested dry quotes captured `2026-12-31T11:32Z` (ZEC `$1,059.99`, BNB `$473.60`; `0.1 ZEC -> 0.221917 BNB`). |
| **BSC Mainnet (`56`) & Testnet (`97`) RPC** | Live Read-Only (`$0.00`) | Refreshed `2026-12-31T20:15:19Z` via `npm run verify:rpc` into [`reports/live_rpc_snapshot.json`](./reports/live_rpc_snapshot.json) (`eth_chainId`, `eth_blockNumber`, `eth_gasPrice` only): **Mainnet `#142,621,819` (`0.05 Gwei`)**, **Testnet `#151,747,042` (`0.1 Gwei`)**. |
| **`NoirGasVoucherEscrow.sol`** (OpenZeppelin `5.6.1`, `solc 0.8.27`) | Local Hardhat Only (`$0.00`) | **26/26 Hardhat unit tests passing** locally (`chainId: 31337`) covering happy-path EIP-712 redemption, low-`s` malleability, compact 64B & invalid `v` sigs, cross-chain (`56` vs `31337`) & cross-contract replay, reentrancy attacks on redeem/refund, reverting relayer atomicity, exact `500 bps` fee & TTL/expiry boundaries, non-payable sponsor rescue (`refundExpiredVoucherTo`), force-fed BNB invariance, `InvalidAttestor`, and selective disclosure. **Zero mainnet or testnet contract deployments executed.** |

## Adversarial Self-Audit & Hardening Summary

| Severity | Component | Finding | Resolution |
| --- | --- | --- | --- |
| **High** | `noirAdapterBridge.mjs` | Sandbox `zcash_sendTransaction` accepted negative/`NaN`/`0` amounts (allowing balance inflation or permanent `NaN` corruption) and used float math. | Switched sandbox balance, fee, send, max-transfer, and shield math to exact `BigInt` zatoshis; validated `amount`, `fundingSource`, `signingMode`, `to`, and `<= 512B` memo. |
| **High** | `zip321.mjs` | Accepted CRLF/control chars, `#fragment`, duplicate query params (smuggling), non-canonical base64url trailing pad bits, unvalidated checksums, unbounded UA length, and `> 21M ZEC` floats. | Added pure-JS SHA-256 Base58Check + Bech32/Bech32m + canonical 5→8 padding checks; rejected CRLF/NUL/fragments/duplicates/`req-` std params/prototype keys/bad `%` escapes; added BigInt `21M ZEC` cap & pre-decode DoS bounds. |
| **High** | `zecBscBridge.mjs` | `parseDecimalUnits` silently truncated excess decimals; `computeBscGasRunway` used float-to-`BigInt` (negative/`NaN`/`Infinity` bugs); `ROUTES[routeId]` lacked `Object.hasOwn`. | Enforced exact decimal precision, `BigInt` wei runway math, `Object.hasOwn(ROUTES, ...)`, `slippageBps` `0..5000`, falsy `0` handling, fetch timeouts, and safe non-JSON error parsing. |
| **High** | `zecCreditDesk.mjs` | Unvalidated `liquidationThresholdPercent`, `bnbPriceUsd`, `usdtPriceUsd`, `borrowAprPercent`, and `borrowAsset` allowed `Infinity`/`NaN`/negative metrics. | Added strict finite bounds validation across all inputs (including `<= 21M` ZEC collateral and `liqThresh > ltv`). |
| **Medium** | `NoirGasVoucherEscrow.sol` | Non-payable contract `sponsor` would permanently trap BNB on expiry; `attestor == address(this)` could brick redeem. | Added sponsor-only `refundExpiredVoucherTo(commitment, receiver)` post-expiry (`UnauthorizedSponsor` / `InvalidRecipient`) and rejected `attestor == address(this)` (`InvalidAttestor`). Kept immutable/ownerless ABI intact. |
| **Medium** | `cli/noirfuel.mjs` | Falsy flags (`--amount 0`, `--zec 0`, `--ltv 0`) silently fell back to defaults; `--route constructor` bypassed lookup; `--memo` on `t1` silently stripped; plain object `flags` lacked prototype guard. | Switched to `Object.create(null)` flags, `Object.hasOwn`, explicit missing-value/numeric checks, and fail-loud transparent memo errors. |
| **Low / Design** | `NoirGasVoucherEscrow.sol` | Open-relayer MEV fee racing (`relayerFeeWei > 0`), mempool commitment-squatting (1-wei grief), shared `attestorNonces`, and ownerless design (no admin/pause keys). | Intentionally kept immutable & ABI-compatible; documented client mitigations (fresh 256-bit random `salt`, `relayerFeeWei = 0` or private relay bundles). |

## Quickstart

```bash
npm install
npm test              # Runs 58 node --test JS checks + 26 local Hardhat Solidity tests
npm run test:js       # JS/SDK/ZIP-321/RPC-schema/CLI specs only
npm run test:sol      # Local Hardhat NoirGasVoucherEscrow.sol tests only
npm run compile       # Compiles contracts/NoirGasVoucherEscrow.sol (solc 0.8.27, cancun)
npm run verify:rpc    # Refreshes read-only BSC Mainnet (56) & Testnet (97) RPC snapshot
npm run build         # Builds static Vite production bundle into docs/
npm run dev           # Local Vite dev server
```

### CLI Usage (`cli/noirfuel.mjs`)

```bash
# Live ZEC -> BNB Gas quote from 1Click API
node cli/noirfuel.mjs quote --route ZEC_TO_BNB_GAS --amount 0.1 --to 0x742d35Cc6634C0532925a3b844Bc454e4438f44e --json

# Live BSC Mainnet (56) block, gas price, balance & transaction runway via viem
node cli/noirfuel.mjs gas-check --bnb 0.22 --address 0x742d35Cc6634C0532925a3b844Bc454e4438f44e --json

# ZIP-321 encode, decode & address privacy classification
node cli/noirfuel.mjs zip321 --amount 0.15 --memo "NoirFuel BNB Gas" --json

# Full WalletStore + NoirZcashWalletAdapter + PCZT guard + RHEA executor check
node cli/noirfuel.mjs adapter-check --json

# ZEC-backed BNB liquidity & health-factor simulator
node cli/noirfuel.mjs ltv --zec 1.5 --ltv 45 --asset USDT --json
```

## Screenshots & Demo Video

| View | Preview |
| --- | --- |
| **1. Shielded ZEC -> BNB Funder** | ![Shielded Funder](./media/01-zec-bnb-funder.jpg) |
| **2. ZIP-321 Checkout & Privacy Audit** | ![ZIP-321 Checkout](./media/02-zip321-checkout.jpg) |
| **3. ZEC-Backed BNB Credit Desk** | ![Credit Desk](./media/03-zec-bnb-credit.jpg) |
| **4. NoirWallet Adapter, Escrow & CLI** | ![Adapter Inspector](./media/04-noir-adapter-cli.jpg) |

- **Narrated Demo Video (`1280×720` H.264 + AAC, 68.6s, 1.7 MB)**: [`media/noirfuel_demo.mp4`](./media/noirfuel_demo.mp4)

## Project Structure

```text
noirfuel-bnb/
├── contracts/
│   └── NoirGasVoucherEscrow.sol   # Atomic EIP-712 gas-voucher escrow (OZ 5.6.1, solc 0.8.27)
├── hardhat.config.cjs             # Isolated CommonJS Hardhat config (cancun, viaIR)
├── scripts/
│   └── verify-live-rpc.mjs        # Read-only BSC Mainnet (56) & Testnet (97) RPC probe
├── reports/
│   └── live_rpc_snapshot.json     # Verified Dec 31 read-only RPC snapshot ($0.00 spend)
├── src/
│   ├── core/
│   │   ├── liveSnapshot.mjs       # Real captured 1Click + BSC 56/97 baseline snapshot
│   │   ├── noirAdapterBridge.mjs  # WalletStore + NoirZcashWalletAdapter + Spec Sandbox Provider
│   │   ├── zecBscBridge.mjs       # 1Click v0 quote client + viem BSC RPC gas runway probe
│   │   ├── zecCreditDesk.mjs      # ZEC-backed BNB LTV, health factor & privacy comparison
│   │   └── zip321.mjs             # Pure-ESM ZIP-321 encoder/parser & address classifier
│   ├── app.mjs                    # Obsidian & Gold 4-tab studio UI
│   ├── qr.mjs                     # Zero-dep ISO/IEC 18004 QR SVG encoder
│   └── styles.css                 # Responsive dark UI (1280×720 & 375×812 safe)
├── cli/noirfuel.mjs               # Shared ESM CLI tool
├── test/
│   ├── noirfuel.test.mjs          # 58 automated node --test checks (SDK, security/ZIP-321, RPC, CLI)
│   └── NoirGasVoucherEscrow.test.cjs # 26 local Hardhat Solidity tests (100% pass)
├── docs/                          # GitHub Pages static build output (+ .nojekyll & media/)
├── PRIVACY_ARCHITECTURE.md        # Detailed Zcash -> BNB privacy & threat model
└── LICENSE                        # MIT License
```

## License

MIT — see [`LICENSE`](./LICENSE).
