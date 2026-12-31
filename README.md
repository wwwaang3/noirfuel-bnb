# NoirFuel BNB

**Shielded ZEC-to-BNB Chain Gas Funder, ZIP-321 Private Checkout, ZEC-Backed Credit Studio & Atomic EIP-712 Gas Voucher Escrow**

Built for the **$10,000 USD `Shielded Labs × NoirWallet — Bringing ZEC to BNB Chain`** track in the **BNB Privacy Hackathon**.

![NoirFuel BNB — Shielded ZEC to BNB Gas Funder](./media/01-zec-bnb-funder.jpg)

## Overview

Bootstrapping a fresh `0x...` address on BNB Chain normally requires withdrawing BNB from a centralized exchange—creating an immediate KYC-to-wallet linkage—or bridging from an existing public EVM wallet. **NoirFuel BNB** breaks that linkability chain across five verified layers:

1. **Shielded ZEC → BNB Gas Funder**: Connects [`@rhea-finance/zcash-wallet-adapter@0.2.12`](https://www.npmjs.com/package/@rhea-finance/zcash-wallet-adapter) (`WalletStore` + `NoirZcashWalletAdapter`), prioritizes the Orchard `u1...` shielded pool (`fundingSource: 'shielded'`), fetches live `dry: true` quotes from `https://1click.chaindefuser.com/v0/quote` (`ZEC -> BNB Gas`, `ZEC -> BSC USDT`, `BSC USDT -> ZEC`), and probes live **BSC Mainnet (`Chain ID 56`)** RPC via `viem` to compute exact gas runway (`BEP-20 USDT transfers`, `PancakeSwap v3 swaps`, `Contract deploys`).
2. **Companion Atomic Escrow (`contracts/NoirGasVoucherEscrow.sol`)**: Solidity `0.8.27` (`EIP712` + `ReentrancyGuard`, OpenZeppelin `5.6.1`) locking sponsor BNB gas against opaque `keccak256(nullifierHash, recipient, quoteHash, salt)` commitments—supporting relayer-agnostic EIP-712 redemption (`redeemVoucherBySig`, `5%` relayer fee ceiling), replay-safe nullifiers, permissionless expiry refunds (`refundExpiredVoucher`), and selective compliance disclosure verification (`verifyComplianceDisclosure`) with **zero plaintext ZEC addresses, memos, or recipient addresses stored on-chain prior to redemption**.
3. **ZIP-321 Private Checkout & Address Privacy Audit**: Encodes, parses, and validates **ZIP-321** `zcash:` payment URIs (exact `<= 512` multi-byte UTF-8 byte unpadded Base64URL memos, single & `.1` multi-payment splits, strict `req-`/padding/decimal checks), classifies mainnet & testnet `u1...`/`utest1...` (`SHIELDED_ORCHARD`), `zs1...`/`ztestsapling1...` (`SHIELDED_SAPLING`), and `t1.../t3.../tm...` (`TRANSPARENT_LEAK_WARNING`), and renders an ISO/IEC 18004 SVG QR code (`src/qr.mjs`).
4. **ZEC-Backed BNB Credit Desk**: Interactive collateral & LTV (`25%–65%`) simulator anchored to live ZEC/BNB/USDT spot prices, health factor, liquidation thresholds, and a shielded-Noir vs. KYCed-CEX privacy trail matrix.
5. **NoirWallet Adapter & CLI Diagnostics**: Live inspector verifying `derived` identity message signing, RHEA aggregation executor integration (`createNoirZcashExecutor`), `WalletStore.autoConnect()`, the strict `WalletMethodNotSupportedError` PCZT guard on `noir.signTransaction()`, companion escrow metrics, and read-only BSC Mainnet (`56`) / Testnet (`97`) RPC snapshots.

## Verified Architecture Boundaries (`$0.00` Live Wallet Spend)

| Verification Layer | Mode | Evidence / Details |
| --- | --- | --- |
| **NoirWallet SDK** (`@rhea-finance/zcash-wallet-adapter@0.2.12`) | Live NPM SDK + Spec Sandbox | Imports `WalletStore`, `WalletMethodNotSupportedError`, `WalletReadyState`, `NoirZcashWalletAdapter`, `createNoirZcashExecutor`, `createRheaZcashWalletAdapter`, `isTransparentZcashAddress`. When `window.noirwallet.zcash` is absent, `installNoirSandboxProvider()` explicitly flags `spec-sandbox-provider` (zero fabricated tx hashes). |
| **1Click Intent API** (`1click.chaindefuser.com/v0`) | Live Read-Only / `dry: true` | Real ZEC/BNB/USDT/USDC spot prices + `ed25519`-attested dry quotes captured `2026-12-31T11:32Z` (ZEC `$1,059.99`, BNB `$473.60`; `0.1 ZEC -> 0.221917 BNB`). |
| **BSC Mainnet (`56`) & Testnet (`97`) RPC** | Live Read-Only (`$0.00`) | Captured via `npm run verify:rpc` into [`reports/live_rpc_snapshot.json`](./reports/live_rpc_snapshot.json) (`eth_chainId`, `eth_blockNumber`, `eth_gasPrice` only): **Mainnet `#142,552,088` (`0.05 Gwei`)**, **Testnet `#151,677,407` (`0.1 Gwei`)**. |
| **`NoirGasVoucherEscrow.sol`** (OpenZeppelin `5.6.1`, `solc 0.8.27`) | Local Hardhat Only (`$0.00`) | **8/8 Hardhat unit tests passing** locally (`chainId: 31337`) covering happy-path EIP-712 redemption, default attestor fallback, double-spend / cross-voucher nullifier reuse reverts, expiry & permissionless refund, bad sig / tampered recipient / wrong complianceHash / nonce / deadline / fee-cap reverts, selective disclosure verification, and input guards. **Zero mainnet or testnet contract deployments executed.** |

## Quickstart

```bash
npm install
npm test              # Runs 31 node --test JS checks + 8 local Hardhat Solidity tests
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
│   ├── noirfuel.test.mjs          # 31 automated node --test checks (SDK, ZIP-321 edge cases, RPC, CLI)
│   └── NoirGasVoucherEscrow.test.cjs # 8 local Hardhat Solidity tests (100% pass)
├── docs/                          # GitHub Pages static build output (+ .nojekyll & media/)
├── PRIVACY_ARCHITECTURE.md        # Detailed Zcash -> BNB privacy & threat model
└── LICENSE                        # MIT License
```

## License

MIT — see [`LICENSE`](./LICENSE).
