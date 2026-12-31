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

const FORBIDDEN_FLAG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith('--') ? args.shift() : 'help';
  const flags = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        const key = a.slice(2, eq);
        if (FORBIDDEN_FLAG_KEYS.has(key)) throw new Error(`Forbidden CLI flag "--${key}"`);
        flags[key] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        if (FORBIDDEN_FLAG_KEYS.has(key)) throw new Error(`Forbidden CLI flag "--${key}"`);
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    }
  }
  return { cmd, flags };
}

function getStringFlag(flags, key, fallback) {
  if (!(key in flags)) return fallback;
  const val = flags[key];
  if (val === true) {
    throw new Error(`Flag "--${key}" requires a value`);
  }
  return String(val);
}

function parsePositiveFiniteFlag(flags, key, fallback) {
  const raw = getStringFlag(flags, key, fallback);
  if (raw === undefined) return undefined;
  const clean = raw.trim();
  if (!clean) throw new Error(`Flag "--${key}" must be a positive number`);
  const num = Number(clean);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid "--${key}" value "${raw}": must be a positive finite number`);
  }
  return num;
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
    const routeId = getStringFlag(flags, 'route', 'ZEC_TO_BNB_GAS');
    if (!Object.hasOwn(ROUTES, routeId)) throw new Error(`Unknown route "${routeId}"`);
    const route = ROUTES[routeId];
    const amountHuman = getStringFlag(flags, 'amount', route.defaultAmount);
    const to = getStringFlag(
      flags,
      'to',
      route.destinationChain === 'bsc'
        ? '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
        : SANDBOX_DEFAULT_ADDRESSES.shielded
    );
    const refund = getStringFlag(
      flags,
      'refund',
      route.originChain === 'zcash'
        ? SANDBOX_DEFAULT_ADDRESSES.transparent
        : '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
    );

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
    const bnb = getStringFlag(flags, 'bnb', '0.15');
    const addr = getStringFlag(flags, 'address', '0x742d35Cc6634C0532925a3b844Bc454e4438f44e');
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
    if ('decode' in flags) {
      const decoded = parseZip321(getStringFlag(flags, 'decode'));
      output(decoded, asJson);
      return;
    }
    const to = getStringFlag(flags, 'to', SANDBOX_DEFAULT_ADDRESSES.shielded);
    const amount = getStringFlag(flags, 'amount', '0.15');
    const memo = getStringFlag(flags, 'memo', '');
    const label = getStringFlag(flags, 'label', 'NoirFuel BNB');
    const audit = classifyZcashAddress(to);
    const uri = encodeZip321({ address: to, amount, memo, label });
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
    const hasCustomPrice = 'zec-price' in flags;
    let zecPriceUsd = hasCustomPrice
      ? parsePositiveFiniteFlag(flags, 'zec-price')
      : base.tokens.ZEC.price;
    let bnbPriceUsd = base.tokens.BNB.price;
    let usdtPriceUsd = base.tokens.USDT.price;
    if (!flags.offline && !hasCustomPrice) {
      try {
        const live = await fetchLiveTokenPrices();
        if (live.tokens.ZEC?.price) zecPriceUsd = live.tokens.ZEC.price;
        if (live.tokens.BNB?.price) bnbPriceUsd = live.tokens.BNB.price;
        if (live.tokens.USDT?.price) usdtPriceUsd = live.tokens.USDT.price;
      } catch {
        // Keep baseline prices if offline
      }
    }
    const zecCollateral = parsePositiveFiniteFlag(flags, 'zec', '1.5');
    const ltvPercent = parsePositiveFiniteFlag(flags, 'ltv', '45');
    const borrowAsset = getStringFlag(flags, 'asset', 'USDT').toUpperCase();
    const sim = simulateZecCredit({
      zecCollateral,
      ltvPercent,
      borrowAsset,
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
