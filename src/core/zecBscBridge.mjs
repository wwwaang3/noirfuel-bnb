/**
 * Pure-ESM 1Click Intent Routing + Live BSC Mainnet (Chain ID 56) Gas Runway Bridge.
 * Uses real `viem` public client for BSC RPC reads and `1click.chaindefuser.com/v0` for ZEC<->BSC quotes.
 */

import { createPublicClient, fallback, formatEther, formatGwei, http, isAddress } from 'viem';
import { bsc } from 'viem/chains';
import { LIVE_BASELINE_SNAPSHOT } from './liveSnapshot.mjs';
import { classifyZcashAddress } from './zip321.mjs';

export const ONECLICK_BASE_URL = 'https://1click.chaindefuser.com/v0';

export const BSC_RPC_ENDPOINTS = [
  'https://bsc-dataseed.bnbchain.org',
  'https://bsc-rpc.publicnode.com',
];

export const ASSET_IDS = {
  ZEC: 'nep141:zec.omft.near',
  BNB: 'nep141:bnb.omdep.near',
  BSC_USDT: 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near',
  BSC_USDC: 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near',
};

export const ROUTES = {
  ZEC_TO_BNB_GAS: {
    id: 'ZEC_TO_BNB_GAS',
    label: 'ZEC -> BNB Gas',
    badge: 'Shielded Gas Refuel',
    originAsset: ASSET_IDS.ZEC,
    destinationAsset: ASSET_IDS.BNB,
    originSymbol: 'ZEC',
    destinationSymbol: 'BNB',
    originDecimals: 8,
    destinationDecimals: 18,
    originChain: 'zcash',
    destinationChain: 'bsc',
    defaultAmount: '0.1',
    description: 'Spend from NoirWallet Orchard shielded pool (u1...) to seed fresh 0x BNB gas.',
  },
  ZEC_TO_BSC_USDT: {
    id: 'ZEC_TO_BSC_USDT',
    label: 'ZEC -> BSC USDT',
    badge: 'Private Stablecoin Funding',
    originAsset: ASSET_IDS.ZEC,
    destinationAsset: ASSET_IDS.BSC_USDT,
    originSymbol: 'ZEC',
    destinationSymbol: 'USDT',
    originDecimals: 8,
    destinationDecimals: 18,
    originChain: 'zcash',
    destinationChain: 'bsc',
    defaultAmount: '0.1',
    description: 'Fund BEP-20 USDT liquidity on BNB Chain directly from shielded ZEC.',
  },
  BSC_USDT_TO_ZEC: {
    id: 'BSC_USDT_TO_ZEC',
    label: 'BSC USDT -> ZEC',
    badge: 'Return to Shielded ZEC',
    originAsset: ASSET_IDS.BSC_USDT,
    destinationAsset: ASSET_IDS.ZEC,
    originSymbol: 'USDT',
    destinationSymbol: 'ZEC',
    originDecimals: 18,
    destinationDecimals: 8,
    originChain: 'bsc',
    destinationChain: 'zcash',
    defaultAmount: '50',
    description: 'Exit BNB Chain BEP-20 USDT back into Zcash and auto-shield to u1... via NoirWallet.',
  },
};

export const BSC_GAS_PROFILES = {
  bep20Transfer: { label: 'BEP-20 USDT Transfers', gasUnits: 65_000n },
  pancakeV3Swap: { label: 'PancakeSwap v3 Swaps', gasUnits: 180_000n },
  contractDeploy: { label: 'Contract Deploys', gasUnits: 1_200_000n },
};

function safeFiniteNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function parseNonNegativeDecimalToWei(val, label = 'BNB amount') {
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(`Invalid ${label} "${val}": must be a non-negative decimal`);
    }
    val = val.toFixed(18).replace(/\.?0+$/, '') || '0';
  }
  if (typeof val !== 'string') {
    throw new Error(`Invalid ${label}: must be a decimal string or finite number`);
  }
  const clean = val.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean)) {
    throw new Error(`Invalid ${label} "${clean}": must be a non-negative decimal`);
  }
  const [whole, frac = ''] = clean.split('.');
  if (frac.length > 18) {
    throw new Error(`Invalid ${label} "${clean}": exceeds 18 decimal places`);
  }
  const paddedFrac = frac.padEnd(18, '0');
  return BigInt(whole) * 10n ** 18n + BigInt(paddedFrac);
}

function parseGasPriceWei(gasPriceWei) {
  if (typeof gasPriceWei === 'bigint') {
    if (gasPriceWei < 0n) throw new Error('Gas price wei cannot be negative');
    return gasPriceWei;
  }
  if (typeof gasPriceWei === 'number') {
    if (!Number.isInteger(gasPriceWei) || gasPriceWei < 0) {
      throw new Error(`Invalid gas price wei "${gasPriceWei}"`);
    }
    return BigInt(gasPriceWei);
  }
  if (typeof gasPriceWei === 'string') {
    const clean = gasPriceWei.trim();
    if (!/^(?:0|[1-9]\d*)$/.test(clean)) {
      throw new Error(`Invalid gas price wei "${gasPriceWei}"`);
    }
    return BigInt(clean);
  }
  throw new Error('Invalid gas price wei');
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  if (typeof AbortController !== 'function' || !timeoutMs) {
    return fetchImpl(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function parseDecimalUnits(amountStr, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`Invalid token decimals "${decimals}" (expected integer 0..36)`);
  }
  if (typeof amountStr === 'number') {
    if (!Number.isFinite(amountStr) || amountStr <= 0) {
      throw new Error(`Invalid positive decimal amount "${amountStr}"`);
    }
    amountStr = String(amountStr);
  }
  if (typeof amountStr !== 'string') {
    throw new Error(`Invalid positive decimal amount "${amountStr}"`);
  }
  const clean = amountStr.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean)) {
    throw new Error(`Invalid positive decimal amount "${amountStr}"`);
  }
  const [whole, frac = ''] = clean.split('.');
  if (frac.length > decimals) {
    throw new Error(
      `Amount "${amountStr}" exceeds maximum precision of ${decimals} decimal places`
    );
  }
  const paddedFrac = frac.padEnd(decimals, '0');
  const combined = (whole + paddedFrac).replace(/^0+/, '') || '0';
  if (combined === '0') throw new Error(`Amount "${amountStr}" rounds to 0 base units`);
  return combined;
}

export async function fetchLiveTokenPrices({
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
} = {}) {
  const res = await fetchWithTimeout(
    fetchImpl,
    `${ONECLICK_BASE_URL}/tokens`,
    { headers: { Accept: 'application/json' } },
    timeoutMs
  );
  if (!res.ok) {
    throw new Error(`1Click /v0/tokens failed (${res.status})`);
  }
  const all = await res.json();
  if (!Array.isArray(all)) {
    throw new Error('1Click /v0/tokens returned unexpected payload (expected array)');
  }
  const find = (assetId) => all.find((t) => t?.assetId === assetId) ?? null;
  const tokens = {
    ZEC: find(ASSET_IDS.ZEC),
    BNB: find(ASSET_IDS.BNB),
    USDT: find(ASSET_IDS.BSC_USDT),
    USDC: find(ASSET_IDS.BSC_USDC),
  };
  return {
    source: 'live-1click-tokens',
    fetchedAt: new Date().toISOString(),
    tokens,
  };
}

/**
 * Computes exact BNB Chain transaction runway for a given BNB amount and live gas price.
 */
export function computeBscGasRunway({
  bnbAmount = '0.149545046205869802',
  gasPriceWei = LIVE_BASELINE_SNAPSHOT.bsc.gasPriceWei,
  bnbPriceUsd = LIVE_BASELINE_SNAPSHOT.tokens.BNB.price,
  existingBnbBalance = '0',
} = {}) {
  const gasWei = parseGasPriceWei(gasPriceWei);
  const priceUsd = Number(bnbPriceUsd);
  if (!Number.isFinite(priceUsd) || priceUsd < 0) {
    throw new Error(`Invalid BNB price USD "${bnbPriceUsd}"`);
  }
  const incomingWei = parseNonNegativeDecimalToWei(bnbAmount, 'BNB amount');
  const existingWei = parseNonNegativeDecimalToWei(existingBnbBalance, 'existing BNB balance');
  const totalWei = incomingWei + existingWei;
  const bnbNum = Number(formatEther(incomingWei));
  const existingNum = Number(formatEther(existingWei));
  const totalBnb = Number(formatEther(totalWei));

  const runway = {};
  for (const [key, profile] of Object.entries(BSC_GAS_PROFILES)) {
    const txCostWei = gasWei * profile.gasUnits;
    const txCostBnb = Number(formatEther(txCostWei));
    const txCostUsd = txCostBnb * priceUsd;
    const count = txCostWei > 0n ? Number(totalWei / txCostWei) : 0;
    runway[key] = {
      label: profile.label,
      gasUnits: Number(profile.gasUnits),
      txCostBnb,
      txCostUsd,
      fundedTxCount: count,
    };
  }

  return {
    gasPriceWei: gasWei.toString(),
    gasPriceGwei: formatGwei(gasWei),
    bnbPriceUsd: priceUsd,
    incomingBnb: bnbNum,
    existingBnbBalance: existingNum,
    totalPostFundBnb: totalBnb,
    runway,
  };
}

/**
 * Queries live BSC Mainnet (Chain ID 56) via viem PublicClient (blockNumber, gasPrice, balance).
 */
export async function probeBscGasState({
  destinationAddress = '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
  outBnbFormatted = LIVE_BASELINE_SNAPSHOT.quotes.ZEC_TO_BNB_GAS.quote.amountOutFormatted,
  bnbPriceUsd = LIVE_BASELINE_SNAPSHOT.tokens.BNB.price,
  rpcEndpoints = BSC_RPC_ENDPOINTS,
} = {}) {
  const client = createPublicClient({
    chain: bsc,
    transport: fallback(rpcEndpoints.map((url) => http(url, { timeout: 8_000 }))),
  });

  const validDest = isAddress(destinationAddress);
  const [blockNumber, gasPrice, balanceWei] = await Promise.all([
    client.getBlockNumber(),
    client.getGasPrice(),
    validDest ? client.getBalance({ address: destinationAddress }) : Promise.resolve(0n),
  ]);

  const existingBnbBalance = formatEther(balanceWei);
  const runway = computeBscGasRunway({
    bnbAmount: outBnbFormatted,
    gasPriceWei: gasPrice.toString(),
    bnbPriceUsd,
    existingBnbBalance,
  });

  return {
    source: 'live-bsc-mainnet-rpc',
    chainId: 56,
    blockNumber: Number(blockNumber),
    gasPriceWei: gasPrice.toString(),
    gasPriceGwei: formatGwei(gasPrice),
    destinationAddress: validDest ? destinationAddress : null,
    existingBnbBalance,
    fetchedAt: new Date().toISOString(),
    ...runway,
  };
}

/**
 * Resolves 1Click ZEC address constraints transparently:
 * 1Click settles ZEC bridge deposit/refund legs to transparent t1/t3 addresses,
 * while NoirWallet funds outgoing ZEC from `shielded` and auto-shields incoming ZEC to `u1...`.
 */
export function resolveBridgeZecSettlementAddress(targetAddress, fallbackTransparent) {
  const audit = classifyZcashAddress(targetAddress);
  if (audit.valid && !audit.isShielded && audit.network === 'mainnet') {
    return {
      bridgeAddress: audit.address,
      finalShieldedAddress: null,
      autoShieldRequired: false,
      note: 'Direct transparent t-address settlement.',
    };
  }
  const fallbackAudit = classifyZcashAddress(fallbackTransparent);
  const cleanFallback =
    fallbackAudit.valid && !fallbackAudit.isShielded && fallbackAudit.network === 'mainnet'
      ? fallbackAudit.address
      : 't1WuLTverQryX4sKQwP2C6CjQL4bB4U6Dc4';
  return {
    bridgeAddress: cleanFallback,
    finalShieldedAddress: audit.valid && audit.isShielded ? audit.address : null,
    autoShieldRequired: true,
    note: '1Click cross-chain settlement uses transparent t1 relay address; NoirWallet shields output to u1... via zcash_shieldFunds.',
  };
}

/**
 * Fetches a reproducible `dry: true` quote with solver signature from `1click.chaindefuser.com/v0/quote`.
 */
export async function fetchDryQuote({
  routeId = 'ZEC_TO_BNB_GAS',
  amountHuman,
  refundAddress,
  recipientAddress,
  fallbackTransparent = 't1WuLTverQryX4sKQwP2C6CjQL4bB4U6Dc4',
  slippageBps = 100,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
} = {}) {
  if (!Object.hasOwn(ROUTES, routeId)) {
    throw new Error(`Unknown NoirFuel route: "${routeId}"`);
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5000) {
    throw new Error(`Invalid slippageBps "${slippageBps}" (expected integer 0..5000)`);
  }
  const route = ROUTES[routeId];

  const effectiveAmount =
    amountHuman === undefined || amountHuman === null ? route.defaultAmount : amountHuman;
  const baseAmount = parseDecimalUnits(effectiveAmount, route.originDecimals);
  const deadline = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  let resolvedRefund = refundAddress;
  let resolvedRecipient = recipientAddress;
  let zecSettlementNote = null;

  if (route.originChain === 'zcash') {
    if (!isAddress(resolvedRecipient)) {
      throw new Error(`Invalid destination BNB Chain 0x address: "${resolvedRecipient}"`);
    }
    const zecRefund = resolveBridgeZecSettlementAddress(resolvedRefund, fallbackTransparent);
    resolvedRefund = zecRefund.bridgeAddress;
    zecSettlementNote =
      'Outgoing ZEC spends from NoirWallet shielded pool (fundingSource: "shielded"); refundTo binds transparent recovery key.';
  } else {
    if (!isAddress(resolvedRefund)) {
      throw new Error(`Invalid origin BNB Chain refund 0x address: "${resolvedRefund}"`);
    }
    const zecDest = resolveBridgeZecSettlementAddress(resolvedRecipient, fallbackTransparent);
    resolvedRecipient = zecDest.bridgeAddress;
    zecSettlementNote = zecDest.note;
  }

  const body = {
    dry: true,
    swapType: 'EXACT_INPUT',
    slippageTolerance: slippageBps,
    originAsset: route.originAsset,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: route.destinationAsset,
    amount: baseAmount,
    refundTo: resolvedRefund,
    refundType: 'ORIGIN_CHAIN',
    recipient: resolvedRecipient,
    recipientType: 'DESTINATION_CHAIN',
    deadline,
  };

  const res = await fetchWithTimeout(
    fetchImpl,
    `${ONECLICK_BASE_URL}/quote`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    },
    timeoutMs
  );

  let data = null;
  if (typeof res.json === 'function') {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  } else if (typeof res.text === 'function') {
    const rawText = await res.text();
    try {
      data = JSON.parse(rawText);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    throw new Error(data?.message || `1Click /v0/quote failed (${res.status})`);
  }
  if (!data || typeof data !== 'object') {
    throw new Error('1Click /v0/quote returned malformed JSON payload');
  }

  return normalizeQuoteResult(routeId, data, {
    source: 'live-1click-quote',
    zecSettlementNote,
    requestedRecipient: recipientAddress,
  });
}

export function normalizeQuoteResult(routeId, raw, meta = {}) {
  if (!Object.hasOwn(ROUTES, routeId)) {
    throw new Error(`Unknown NoirFuel route: "${routeId}"`);
  }
  const route = ROUTES[routeId];
  const q = raw?.quote || {};
  const inNum = safeFiniteNumber(q.amountInFormatted, 0);
  const outNum = safeFiniteNumber(q.amountOutFormatted, 0);
  const inUsd = safeFiniteNumber(q.amountInUsd, 0);
  const outUsd = safeFiniteNumber(q.amountOutUsd, 0);
  const feeUsd = Math.max(0, inUsd - outUsd);
  const effectiveRate = inNum > 0 ? outNum / inNum : 0;

  return {
    routeId,
    routeLabel: route.label,
    originSymbol: route.originSymbol,
    destinationSymbol: route.destinationSymbol,
    source: meta.source || 'baseline-snapshot',
    amountInFormatted: q.amountInFormatted,
    amountInUsd: inUsd,
    amountOutFormatted: q.amountOutFormatted,
    amountOutUsd: outUsd,
    minAmountOut: q.minAmountOut,
    effectiveRate,
    impliedSpreadUsd: feeUsd,
    impliedSpreadPct: inUsd > 0 ? (feeUsd / inUsd) * 100 : 0,
    timeEstimateSeconds: q.timeEstimate,
    signature: raw?.signature,
    correlationId: raw?.correlationId,
    timestamp: raw?.timestamp,
    quoteRequest: raw?.quoteRequest,
    zecSettlementNote: meta.zecSettlementNote || null,
    requestedRecipient: meta.requestedRecipient || raw?.quoteRequest?.recipient || null,
  };
}

export function getBaselineMarketBundle() {
  return {
    capturedAt: LIVE_BASELINE_SNAPSHOT.capturedAt,
    source: 'verified-baseline-snapshot',
    tokens: LIVE_BASELINE_SNAPSHOT.tokens,
    bsc: {
      ...LIVE_BASELINE_SNAPSHOT.bsc,
      ...computeBscGasRunway({
        bnbAmount: LIVE_BASELINE_SNAPSHOT.quotes.ZEC_TO_BNB_GAS.quote.amountOutFormatted,
        gasPriceWei: LIVE_BASELINE_SNAPSHOT.bsc.gasPriceWei,
        bnbPriceUsd: LIVE_BASELINE_SNAPSHOT.tokens.BNB.price,
      }),
    },
    bscTestnet: LIVE_BASELINE_SNAPSHOT.bscTestnet,
    quotes: {
      ZEC_TO_BNB_GAS: normalizeQuoteResult(
        'ZEC_TO_BNB_GAS',
        LIVE_BASELINE_SNAPSHOT.quotes.ZEC_TO_BNB_GAS,
        {
          source: 'verified-baseline-snapshot',
          zecSettlementNote:
            'Outgoing ZEC spends from NoirWallet shielded pool (fundingSource: "shielded"); refundTo binds transparent recovery key.',
        }
      ),
      ZEC_TO_BSC_USDT: normalizeQuoteResult(
        'ZEC_TO_BSC_USDT',
        LIVE_BASELINE_SNAPSHOT.quotes.ZEC_TO_BSC_USDT,
        {
          source: 'verified-baseline-snapshot',
          zecSettlementNote:
            'Outgoing ZEC spends from NoirWallet shielded pool (fundingSource: "shielded"); settles BEP-20 USDT on BSC.',
        }
      ),
      BSC_USDT_TO_ZEC: normalizeQuoteResult(
        'BSC_USDT_TO_ZEC',
        LIVE_BASELINE_SNAPSHOT.quotes.BSC_USDT_TO_ZEC,
        {
          source: 'verified-baseline-snapshot',
          zecSettlementNote:
            '1Click cross-chain settlement uses transparent t1 relay address; NoirWallet shields output to u1... via zcash_shieldFunds.',
        }
      ),
    },
  };
}
