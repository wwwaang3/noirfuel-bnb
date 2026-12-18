# NoirFuel BNB

**Shielded ZEC-to-BNB Chain Gas Funder, ZIP-321 Private Checkout & ZEC-Backed Credit Studio**

Built for the **$10,000 USD `Shielded Labs × NoirWallet — Bringing ZEC to BNB Chain`** track in the **BNB Privacy Hackathon**.

![NoirFuel BNB — Shielded ZEC to BNB Gas Funder](./media/01-zec-bnb-funder.jpg)

## Overview

Bootstrapping a fresh `0x...` address on BNB Chain normally requires withdrawing BNB from a centralized exchange—creating an immediate KYC-to-wallet linkage—or bridging from an existing public EVM wallet. **NoirFuel BNB** breaks that linkability chain:

1. **Shielded ZEC -> BNB Gas Funder**: Connects [`@rhea-finance/zcash-wallet-adapter@0.2.12`](https://www.npmjs.com/package/@rhea-finance/zcash-wallet-adapter) (`WalletStore` + `NoirZcashWalletAdapter`), prioritizes the Orchard `u1...` shielded pool (`fundingSource: 'shielded'`), fetches live `dry: true` quotes from `https://1click.chaindefuser.com/v0/quote` (`ZEC -> BNB Gas`, `ZEC -> BSC USDT`, `BSC USDT -> ZEC`), and probes live **BSC Mainnet (`Chain ID 56`)** RPC via `viem` to compute exact gas runway (`BEP-20 USDT transfers`, `PancakeSwap v3 swaps`, `Contract deploys`).
2. **ZIP-321 Private Checkout & Address Privacy Audit**: Encodes, parses, and validates **ZIP-321** `zcash:` payment URIs (`<= 512` UTF-8 byte unpadded Base64URL memos, single & `.1` multi-payment splits), classifies `u1...` (`SHIELDED_ORCHARD`), `zs1...` (`SHIELDED_SAPLING`), and `t1.../t3...` (`TRANSPARENT_LEAK_WARNING`), and renders an ISO/IEC 18004 SVG QR code (`src/qr.mjs`).
3. **ZEC-Backed BNB Credit Desk**: Interactive collateral & LTV (`25%–65%`) simulator anchored to live ZEC/BNB/USDT spot prices, health factor, liquidation thresholds, and a shielded-Noir vs. KYCed-CEX privacy trail matrix.
4. **NoirWallet Adapter & CLI Diagnostics**: Live inspector verifying `derived` identity message signing, RHEA aggregation executor integration (`createNoirZcashExecutor`), `WalletStore.autoConnect()`, and the strict `WalletMethodNotSupportedError` PCZT guard on `noir.signTransaction()`.

## Verified Architecture Boundaries

- **Real NoirWallet SDK (`@rhea-finance/zcash-wallet-adapter@0.2.12`)**: Imports `WalletStore`, `WalletMethodNotSupportedError`, `WalletReadyState` from `/core`, `NoirZcashWalletAdapter` from `/noir-wallet`, and `createNoirZcashExecutor`, `createRheaZcashWalletAdapter`, `isTransparentZcashAddress` from `/aggregation`.
- **Live 1Click Intent API (`https://1click.chaindefuser.com/v0`)**: Fetches real ZEC, BNB, USDT, USDC prices (`/v0/tokens`) and reproducible `dry: true` cross-chain quotes (`/v0/quote`) with `ed25519` solver signatures. Cross-chain ZEC legs use a valid `t1...` transparent relay/recovery address per 1Click / RHEA protocol constraints, while outgoing ZEC transfers spend from `fundingSource: 'shielded'` and incoming ZEC flows flag `zcash_shieldFunds` follow-up shielding.
- **Live BSC Mainnet (`Chain ID 56`) RPC via `viem`**: Queries `bsc-dataseed.bnbchain.org` (with `bsc-rpc.publicnode.com` fallback) for live `eth_blockNumber`, `eth_gasPrice`, and destination `eth_getBalance`.
- **Spec-Compliant Sandbox Provider**: When the NoirWallet browser extension is not injected (`window.noirwallet.zcash`), users and automated evaluators can activate `installNoirSandboxProvider()` — strictly flagged as `spec-sandbox-provider` (zero fabricated mainnet tx hashes).

## Quickstart

```bash
npm install
npm test              # Runs 24 node --test checks (SDK, ZIP-321, bridge, LTV, QR, CLI)
npm run build         # Builds static Vite production bundle into docs/
npm run dev           # Local Vite dev server
```

### CLI Usage (`cli/noirfuel.mjs`)

```bash
# Live ZEC -> BNB Gas quote from 1Click API
node cli/noirfuel.mjs quote --route ZEC_TO_BNB_GAS --amount 0.1 --to 0x742d35Cc6634C0532925a3b844Bc454e4438f44e --json

# Live BSC Mainnet (56) block, gas price, balance & transaction runway via viem
node cli/noirfuel.mjs gas-check --bnb 0.15 --address 0x742d35Cc6634C0532925a3b844Bc454e4438f44e --json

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
| **4. NoirWallet Adapter & CLI Inspector** | ![Adapter Inspector](./media/04-noir-adapter-cli.jpg) |

- **Narrated Demo Video (`1280×720` H.264 + AAC)**: [`media/noirfuel_demo.mp4`](./media/noirfuel_demo.mp4)

## Project Structure

```text
noirfuel-bnb/
├── src/
│   ├── core/
│   │   ├── liveSnapshot.mjs       # Real captured 1Click + BSC Chain 56 baseline snapshot
│   │   ├── noirAdapterBridge.mjs  # WalletStore + NoirZcashWalletAdapter + Spec Sandbox Provider
│   │   ├── zecBscBridge.mjs       # 1Click v0 quote client + viem BSC RPC gas runway probe
│   │   ├── zecCreditDesk.mjs      # ZEC-backed BNB LTV, health factor & privacy comparison
│   │   └── zip321.mjs             # Pure-ESM ZIP-321 encoder/parser & address classifier
│   ├── app.mjs                    # Obsidian & Gold 4-tab studio UI
│   ├── qr.mjs                     # Zero-dep ISO/IEC 18004 QR SVG encoder
│   └── styles.css                 # Responsive dark UI (1280×720 & 375×812 safe)
├── cli/noirfuel.mjs               # Shared ESM CLI tool
├── test/noirfuel.test.mjs         # 24 automated node --test specs
├── docs/                          # GitHub Pages static build output (+ .nojekyll & media/)
├── PRIVACY_ARCHITECTURE.md        # Detailed Zcash -> BNB privacy & threat model
└── LICENSE                        # MIT License
```

## License

MIT — see [`LICENSE`](./LICENSE).
