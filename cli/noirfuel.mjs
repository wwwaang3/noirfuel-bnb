#!/usr/bin/env node
/**
 * NoirFuel BNB CLI — Shielded ZEC-to-BNB Gas Funder, ZIP-321 & NoirWallet Diagnostics.
 * Shares pure-ESM core modules with the Vite web studio and node:test suite.
 */

import {
  SANDBOX_DEFAULT_ADDRESSES,
  createNoirFuelWalletController,
  createSandboxWindowHost,
} from '../src/core/noirAdapterBridge.mjs';
import {
  ROUTES,
  computeBscGasRunway,
  fetchDryQuote,
  fetchLiveTokenPrices,
  getBaselineMarketBundle,
  probeBscGasState,
} from '../src/core/zecBscBridge.mjs';
import {
  classifyZcashAddress,
  encodeZip321,
  parseZip321,
} from '../src/core/zip321.mjs';
import { simulateZecCredit } from '../src/core/zecCreditDesk.mjs';

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith('--') ? args.shift() : 'help';
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = args[i + 1];
        if (next && !next.startsWith('--')) {
          flags[a.slice(2)] = next;
          i++;
        } else {
          flags[a.slice(2)] = true;
        }
      }
    }
  }
  return { cmd, flags };
}

function output(data, asJson) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else if (typeof data === 'string') {
    console.log(data);
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv);
  const asJson = Boolean(flags.json);

  if (cmd === 'help' || flags.help) {
    console.log(`NoirFuel BNB CLI
Usage:
  node cli/noirfuel.mjs quote [--route ZEC_TO_BNB_GAS|ZEC_TO_BSC_USDT|BSC_USDT_TO_ZEC] [--amount 0.1] [--to 0x...] [--offline] [--json]
  node cli/noirfuel.mjs gas-check [--bnb 0.15] [--address 0x...] [--offline] [--json]
  node cli/noirfuel.mjs zip321 [--to u1...] [--amount 0.15] [--memo "note"] [--decode "zcash:..."] [--json]
  node cli/noirfuel.mjs adapter-check [--json]
  node cli/noirfuel.mjs ltv [--zec 1.5] [--ltv 45] [--asset USDT|BNB] [--json]`);
    return;
  }

  if (cmd === 'quote') {
    const routeId = String(flags.route || 'ZEC_TO_BNB_GAS');
    const route = ROUTES[routeId];
    if (!route) throw new Error(`Unknown route "${routeId}"`);
    const amountHuman = String(flags.amount || route.defaultAmount);
    const to =
      String(flags.to || '') ||
      (route.destinationChain === 'bsc'
        ? '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
        : SANDBOX_DEFAULT_ADDRESSES.shielded);
    const refund =
      String(flags.refund || '') ||
      (route.originChain === 'zcash'
        ? SANDBOX_DEFAULT_ADDRESSES.transparent
        : '0x742d35Cc6634C0532925a3b844Bc454e4438f44e');

    let result;
    if (flags.offline) {
      result = getBaselineMarketBundle().quotes[routeId];
    } else {
      result = await fetchDryQuote({
        routeId,
        amountHuman,
        refundAddress: refund,
        recipientAddress: to,
      });
    }
    output(result, asJson);
    return;
  }

  if (cmd === 'gas-check') {
    const bnb = String(flags.bnb || '0.15');
    const addr = String(flags.address || '0x742d35Cc6634C0532925a3b844Bc454e4438f44e');
    if (flags.offline) {
      const base = getBaselineMarketBundle();
      output(
        {
          source: 'offline-baseline-snapshot',
          blockNumber: base.bsc.blockNumber,
          ...computeBscGasRunway({
            bnbAmount: bnb,
            gasPriceWei: base.bsc.gasPriceWei,
            bnbPriceUsd: base.tokens.BNB.price,
          }),
        },
        asJson
      );
      return;
    }
    const [prices, rpc] = await Promise.all([
      fetchLiveTokenPrices().catch(() => null),
      probeBscGasState({ destinationAddress: addr, outBnbFormatted: bnb }),
    ]);
    const bnbPriceUsd = prices?.tokens?.BNB?.price ?? rpc.bnbPriceUsd;
    output(
      {
        ...rpc,
        ...computeBscGasRunway({
          bnbAmount: bnb,
          gasPriceWei: rpc.gasPriceWei,
          bnbPriceUsd,
          existingBnbBalance: rpc.existingBnbBalance,
        }),
      },
      asJson
    );
    return;
  }

  if (cmd === 'zip321') {
    if (flags.decode) {
      const decoded = parseZip321(String(flags.decode));
      output(decoded, asJson);
      return;
    }
    const to = String(flags.to || SANDBOX_DEFAULT_ADDRESSES.shielded);
    const amount = String(flags.amount || '0.15');
    const memo = flags.memo ? String(flags.memo) : '';
    const label = flags.label ? String(flags.label) : 'NoirFuel BNB';
    const audit = classifyZcashAddress(to);
    const uri = encodeZip321({ address: to, amount, memo: audit.supportsMemo ? memo : '', label });
    const parsed = parseZip321(uri);
    output({ uri, audit, parsed }, asJson);
    return;
  }

  if (cmd === 'adapter-check') {
    const host = createSandboxWindowHost();
    const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 50 });
    await ctrl.enableSandboxProvider();
    const conn = await ctrl.connectWallet();
    const auto = await ctrl.autoConnectWallet();
    const balance = await ctrl.fetchBalance();
    const sig = await ctrl.signIdentityMessage('NoirFuel BNB CLI verification', 'derived');
    const pcztGuard = await ctrl.testPcztGuard();
    const sendRes = await ctrl.sendShieldedTransaction({
      to: SANDBOX_DEFAULT_ADDRESSES.transparent,
      amount: '0.05',
      memo: 'CLI shielded send check',
      fundingSource: 'shielded',
    });
    const rhea = await ctrl.verifyRheaAggregationExecutor();
    await ctrl.disconnectWallet();

    output(
      {
        sdk: '@rhea-finance/zcash-wallet-adapter@0.2.12',
        providerMode: conn.providerMode,
        connectedShieldedAddress: conn.shieldedAddress,
        transparentAddress: conn.transparentAddress,
        primaryAddressIsShielded: conn.address === conn.shieldedAddress,
        autoConnectRestored: auto.restored,
        initialShieldedBalance: balance.shielded,
        derivedSignatureMode: sig.signingMode,
        derivedSignerAddress: sig.address,
        pcztGuardErrorName: pcztGuard.errorName,
        pcztGuardPassed: pcztGuard.guarded,
        shieldedSendTxid: sendRes.txid,
        postSendShieldedBalance: sendRes.updatedBalance.shielded,
        rheaAggregationExecutor: rhea,
      },
      asJson
    );
    return;
  }

  if (cmd === 'ltv') {
    const base = getBaselineMarketBundle();
    let zecPriceUsd = flags['zec-price'] ? Number(flags['zec-price']) : base.tokens.ZEC.price;
    let bnbPriceUsd = base.tokens.BNB.price;
    let usdtPriceUsd = base.tokens.USDT.price;
    if (!flags.offline && !flags['zec-price']) {
      try {
        const live = await fetchLiveTokenPrices();
        if (live.tokens.ZEC?.price) zecPriceUsd = live.tokens.ZEC.price;
        if (live.tokens.BNB?.price) bnbPriceUsd = live.tokens.BNB.price;
        if (live.tokens.USDT?.price) usdtPriceUsd = live.tokens.USDT.price;
      } catch {
        // Keep baseline prices if offline
      }
    }
    const sim = simulateZecCredit({
      zecCollateral: Number(flags.zec || 1.5),
      ltvPercent: Number(flags.ltv || 45),
      borrowAsset: String(flags.asset || 'USDT').toUpperCase(),
      zecPriceUsd,
      bnbPriceUsd,
      usdtPriceUsd,
    });
    output(sim, asJson);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
