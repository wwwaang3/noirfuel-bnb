import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  SANDBOX_DEFAULT_ADDRESSES,
  WalletMethodNotSupportedError,
  WalletReadyState,
  createNoirFuelWalletController,
  createSandboxWindowHost,
  installNoirSandboxProvider,
} from '../src/core/noirAdapterBridge.mjs';
import {
  ROUTES,
  computeBscGasRunway,
  fetchDryQuote,
  getBaselineMarketBundle,
  parseDecimalUnits,
  resolveBridgeZecSettlementAddress,
} from '../src/core/zecBscBridge.mjs';
import {
  MAX_ZATOSHIS,
  classifyZcashAddress,
  decodeBase64Url,
  encodeBase64UrlNoPad,
  encodeZip321,
  parseZip321,
  validateZecAmount,
} from '../src/core/zip321.mjs';
import {
  normalizeQuoteResult,
  fetchLiveTokenPrices,
} from '../src/core/zecBscBridge.mjs';
import { simulateZecCredit } from '../src/core/zecCreditDesk.mjs';
import { generateQrMatrix, renderQrSvg } from '../src/qr.mjs';
import { LIVE_BASELINE_SNAPSHOT } from '../src/core/liveSnapshot.mjs';

const SAMPLE_SAPLING =
  'zs1qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qursw9krx8s';
const SAMPLE_UTEST =
  'utest1q8s9m2v7k4p6w0n3r5t8x2c4y6h8j0a2e4g6l8m0p2q4r6s8t0v2w4x6y8z0a2c4e6g8j0l2n4p6qag4xsl';
const SAMPLE_ZTEST =
  'ztestsapling1qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswdp39qy';
const SAMPLE_T3 = 't3ahsQT5ccfNRSuVoYkwVsE2LCYBcRN9Ks3';
const SAMPLE_TM = 'tmJ35vxhqVKFgRDbGWHeGKex6fUj6gJ1Ego';
const SAMPLE_T2 = 't2ASpQMUdHLvZLXr7Er7fzET6ckDCY5KpFN';

test('1. NoirAdapter reports NotDetected before provider injection', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  const det = await ctrl.detectProvider();
  assert.equal(det.detected, false);
  assert.equal(det.readyState, WalletReadyState.NotDetected);
  assert.equal(det.providerMode, 'not-detected');
});

test('2. installNoirSandboxProvider injects window.noirwallet.zcash & triggers WalletStore connect', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  const conn = await ctrl.connectWallet();
  assert.equal(conn.isConnected, true);
  assert.equal(conn.providerMode, 'spec-sandbox-provider');
  assert.equal(conn.shieldedAddress, SANDBOX_DEFAULT_ADDRESSES.shielded);
  assert.equal(conn.transparentAddress, SANDBOX_DEFAULT_ADDRESSES.transparent);
  assert.equal(conn.address, conn.shieldedAddress, 'Primary adapter address must be shielded');
});

test('3. NoirAdapter getBalance returns shielded, transparent, spendable, and accounts', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  const bal = await ctrl.fetchBalance();
  assert.equal(bal.shielded, '1.84500000');
  assert.equal(bal.transparent, '0.02500000');
  assert.equal(bal.spendable, '1.84490000');
  assert.ok(Array.isArray(bal.accounts) && bal.accounts.length >= 1);
});

test('4. NoirAdapter signMessage supports derived signingMode with distinct identity key & originAddress', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  const res = await ctrl.signIdentityMessage('NoirFuel BNB auth nonce 99', 'derived');
  assert.equal(res.signingMode, 'derived');
  assert.equal(res.originAddress, SANDBOX_DEFAULT_ADDRESSES.transparent);
  assert.notEqual(res.address, res.originAddress);
  assert.ok(res.signature.startsWith('noir-sandbox-sig-v1:'));
  assert.ok(res.publicKey.startsWith('02'));
});

test('5. NoirAdapter signAndSendTransaction debits shielded balance and returns txid', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  const sent = await ctrl.sendShieldedTransaction({
    to: SANDBOX_DEFAULT_ADDRESSES.transparent,
    amount: '0.1',
    memo: 'BSC fuel deposit',
    fundingSource: 'shielded',
  });
  assert.ok(sent.txid.startsWith('sandbox_'));
  assert.equal(sent.fundingSource, 'shielded');
  assert.equal(sent.updatedBalance.shielded, '1.74490000');
});

test('6. NoirAdapter signTransaction strictly throws WalletMethodNotSupportedError (PCZT guard)', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  await assert.rejects(
    () => ctrl.noir.signTransaction({ pczt: '0xdeadbeef', network: 'mainnet' }),
    (err) => err instanceof WalletMethodNotSupportedError
  );
  const guard = await ctrl.testPcztGuard();
  assert.equal(guard.guarded, true);
  assert.equal(guard.errorName, 'WalletMethodNotSupportedError');
});

test('7. WalletStore autoConnect restores previously connected NoirWallet session silently', async () => {
  const host = createSandboxWindowHost();
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  const ctrl1 = createNoirFuelWalletController({ targetWindow: host, storage, detectionTimeout: 30 });
  await ctrl1.enableSandboxProvider();
  await ctrl1.connectWallet();

  // New controller with same storage & injected host simulates page reload
  const ctrl2 = createNoirFuelWalletController({ targetWindow: host, storage, detectionTimeout: 30 });
  const auto = await ctrl2.autoConnectWallet();
  assert.equal(auto.restored, true);
  assert.equal(auto.isConnected, true);
  assert.equal(auto.shieldedAddress, SANDBOX_DEFAULT_ADDRESSES.shielded);
});

test('8. RHEA Aggregation Executor integrates cleanly with NoirZcashWalletAdapter', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  const rhea = await ctrl.verifyRheaAggregationExecutor();
  assert.deepEqual(rhea.executorKinds, ['zcash-transfer']);
  assert.equal(rhea.signerChain, 'zcash');
  assert.equal(rhea.validTransparentDepositAccepted, true);
  assert.equal(rhea.shieldedAddressRejectedForDepositLeg, true);
});

test('9. NoirWallet provider cleanup & disconnect revokes connection state', async () => {
  const host = createSandboxWindowHost();
  const handle = installNoirSandboxProvider(host);
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.connectWallet();
  const snap = await ctrl.disconnectWallet();
  assert.equal(snap.isConnected, false);
  assert.equal(snap.shieldedAddress, null);
  handle.cleanup();
  assert.equal(host.noirwallet, undefined);
});

test('10. ZIP-321 Base64URL encoding has no "=" padding and round-trips UTF-8 text', () => {
  const text = 'NoirFuel BNB Gas Refuel — 🔐 100%';
  const b64u = encodeBase64UrlNoPad(text);
  assert.equal(b64u.includes('='), false);
  assert.equal(b64u.includes('+'), false);
  assert.equal(b64u.includes('/'), false);
  assert.equal(decodeBase64Url(b64u), text);
});

test('11. ZIP-321 single-payment encode & parse round-trips shielded u1 address, amount, memo, and label', () => {
  const uri = encodeZip321({
    address: SANDBOX_DEFAULT_ADDRESSES.shielded,
    amount: '0.15',
    memo: 'Pay gas for fresh 0x742d',
    label: 'NoirFuel Checkout',
  });
  assert.ok(uri.startsWith(`zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?`));
  const parsed = parseZip321(uri);
  assert.equal(parsed.isMultiPayment, false);
  assert.equal(parsed.allShielded, true);
  assert.equal(parsed.primary.amount, '0.15');
  assert.equal(parsed.primary.memo, 'Pay gas for fresh 0x742d');
  assert.equal(parsed.primary.label, 'NoirFuel Checkout');
});

test('12. ZIP-321 multi-payment URI (.1 split) encodes and parses cleanly', () => {
  const uri = encodeZip321({
    payments: [
      { address: SANDBOX_DEFAULT_ADDRESSES.shielded, amount: '0.25', memo: 'Primary gas note' },
      { address: SAMPLE_SAPLING, amount: '0.025', memo: 'Relayer tip' },
    ],
  });
  assert.ok(uri.includes('address.1='));
  assert.ok(uri.includes('amount.1=0.025'));
  const parsed = parseZip321(uri);
  assert.equal(parsed.isMultiPayment, true);
  assert.equal(parsed.paymentCount, 2);
  assert.equal(parsed.allShielded, true);
  assert.equal(parsed.payments[1].memo, 'Relayer tip');
});

test('13. ZIP-321 rejects memos exceeding 512 UTF-8 bytes', () => {
  const bigMemo = 'A'.repeat(513);
  assert.throws(
    () => encodeZip321({ address: SANDBOX_DEFAULT_ADDRESSES.shielded, amount: '0.1', memo: bigMemo }),
    /512 UTF-8 bytes/
  );
});

test('14. ZIP-321 rejects encrypted memo on transparent t1 address', () => {
  assert.throws(
    () => encodeZip321({ address: SANDBOX_DEFAULT_ADDRESSES.transparent, amount: '0.1', memo: 'Secret' }),
    /cannot receive encrypted ZIP-321 memos/
  );
});

test('15. Zcash Address Privacy Classifier distinguishes Orchard u1, Sapling zs1, and transparent t1 leak warning', () => {
  const u1 = classifyZcashAddress(SANDBOX_DEFAULT_ADDRESSES.shielded);
  const zs1 = classifyZcashAddress(SAMPLE_SAPLING);
  const t1 = classifyZcashAddress(SANDBOX_DEFAULT_ADDRESSES.transparent);
  const bad = classifyZcashAddress('0x742d35Cc6634C0532925a3b844Bc454e4438f44e');

  assert.equal(u1.category, 'SHIELDED_ORCHARD');
  assert.equal(u1.isShielded, true);
  assert.equal(zs1.category, 'SHIELDED_SAPLING');
  assert.equal(zs1.isShielded, true);
  assert.equal(t1.category, 'TRANSPARENT_LEAK_WARNING');
  assert.equal(t1.isShielded, false);
  assert.equal(bad.category, 'INVALID');
});

test('16. parseDecimalUnits handles exact 8-decimal ZEC and 18-decimal BSC amounts without float drift', () => {
  assert.equal(parseDecimalUnits('0.1', 8), '10000000');
  assert.equal(parseDecimalUnits('0.00000001', 8), '1');
  assert.equal(parseDecimalUnits('50', 18), '50000000000000000000');
  assert.equal(parseDecimalUnits('1.2345', 18), '1234500000000000000');
});

test('17. computeBscGasRunway computes exact BEP-20, PancakeSwap v3, and deploy counts from live gas price', () => {
  const runway = computeBscGasRunway({
    bnbAmount: '0.15',
    gasPriceWei: '50000000', // 0.05 Gwei
    bnbPriceUsd: 442.78,
  });
  assert.equal(runway.gasPriceGwei, '0.05');
  assert.equal(runway.runway.bep20Transfer.fundedTxCount, Math.floor(0.15e18 / (50_000_000 * 65_000)));
  assert.equal(runway.runway.pancakeV3Swap.fundedTxCount, Math.floor(0.15e18 / (50_000_000 * 180_000)));
  assert.equal(runway.runway.contractDeploy.fundedTxCount, Math.floor(0.15e18 / (50_000_000 * 1_200_000)));
});

test('18. resolveBridgeZecSettlementAddress maps u1 recipient to transparent relay + autoShield flag', () => {
  const resolved = resolveBridgeZecSettlementAddress(
    SANDBOX_DEFAULT_ADDRESSES.shielded,
    SANDBOX_DEFAULT_ADDRESSES.transparent
  );
  assert.equal(resolved.bridgeAddress, SANDBOX_DEFAULT_ADDRESSES.transparent);
  assert.equal(resolved.finalShieldedAddress, SANDBOX_DEFAULT_ADDRESSES.shielded);
  assert.equal(resolved.autoShieldRequired, true);
});

test('19. fetchDryQuote constructs valid 1Click POST /v0/quote payload across all 3 ZEC<->BSC routes', async () => {
  const capturedCalls = [];
  const mockFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    capturedCalls.push(body);
    return {
      ok: true,
      status: 201,
      async json() {
        return LIVE_BASELINE_SNAPSHOT.quotes.ZEC_TO_BNB_GAS;
      },
    };
  };

  for (const routeId of Object.keys(ROUTES)) {
    const q = await fetchDryQuote({
      routeId,
      amountHuman: ROUTES[routeId].defaultAmount,
      refundAddress:
        ROUTES[routeId].originChain === 'zcash'
          ? SANDBOX_DEFAULT_ADDRESSES.shielded
          : '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
      recipientAddress:
        ROUTES[routeId].destinationChain === 'bsc'
          ? '0x742d35Cc6634C0532925a3b844Bc454e4438f44e'
          : SANDBOX_DEFAULT_ADDRESSES.shielded,
      fetchImpl: mockFetch,
    });
    assert.equal(q.routeId, routeId);
    assert.ok(q.signature.startsWith('ed25519:'));
  }
  assert.equal(capturedCalls.length, 3);
  assert.equal(capturedCalls[0].dry, true);
  assert.equal(capturedCalls[2].recipient, SANDBOX_DEFAULT_ADDRESSES.transparent);
});

test('20. getBaselineMarketBundle exposes real captured baseline prices, BSC block, and 3 routes', () => {
  const bundle = getBaselineMarketBundle();
  assert.equal(bundle.bsc.chainId, 56);
  assert.ok(bundle.bsc.blockNumber > 140_000_000);
  assert.ok(bundle.tokens.ZEC.price > 0);
  assert.ok(bundle.tokens.BNB.price > 0);
  assert.ok(bundle.quotes.ZEC_TO_BNB_GAS.amountOutFormatted);
  assert.ok(bundle.quotes.ZEC_TO_BSC_USDT.amountOutFormatted);
  assert.ok(bundle.quotes.BSC_USDT_TO_ZEC.amountOutFormatted);
});

test('21. simulateZecCredit calculates accurate LTV, health factor, liquidation price, and privacy matrix', () => {
  const sim = simulateZecCredit({
    zecCollateral: 2.0,
    ltvPercent: 40,
    zecPriceUsd: 600,
    bnbPriceUsd: 400,
    usdtPriceUsd: 1,
    borrowAsset: 'USDT',
  });
  assert.equal(sim.metrics.collateralUsd, 1200);
  assert.equal(sim.metrics.borrowUsd, 480);
  assert.equal(sim.metrics.borrowableAmount, 480);
  // Health factor = (1200 * 0.75) / 480 = 1.875
  assert.equal(sim.metrics.healthFactor, 1.875);
  assert.equal(sim.metrics.riskBand, 'CONSERVATIVE');
  // Liq price = 480 / (2 * 0.75) = 320
  assert.equal(sim.metrics.liquidationPriceUsd, 320);
  assert.equal(sim.privacyComparison.length, 4);
});

test('22. QR matrix & SVG generator produces valid ISO 18004 crisp SVG for ZIP-321 URIs', () => {
  const uri = encodeZip321({
    address: SANDBOX_DEFAULT_ADDRESSES.shielded,
    amount: '0.1',
    memo: 'NoirFuel QR test',
  });
  const matrix = generateQrMatrix(uri);
  assert.ok(matrix.size >= 21 && matrix.size <= 89);
  // Verify top-left 7x7 finder outer ring
  assert.equal(matrix.grid[0][0], 1);
  assert.equal(matrix.grid[0][6], 1);
  assert.equal(matrix.grid[1][1], 0);
  assert.equal(matrix.grid[3][3], 1);

  const svg = renderQrSvg(uri);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('data-qr-version='));
  assert.ok(svg.includes('<path d="'));
});

test('23. CLI adapter-check --json executes full NoirWallet SDK contract cleanly', () => {
  const cliPath = resolve('cli/noirfuel.mjs');
  const raw = execFileSync(process.execPath, [cliPath, 'adapter-check', '--json'], {
    encoding: 'utf8',
  });
  const res = JSON.parse(raw);
  assert.equal(res.primaryAddressIsShielded, true);
  assert.equal(res.autoConnectRestored, true);
  assert.equal(res.pcztGuardPassed, true);
  assert.equal(res.pcztGuardErrorName, 'WalletMethodNotSupportedError');
  assert.equal(res.derivedSignatureMode, 'derived');
  assert.ok(res.shieldedSendTxid.startsWith('sandbox_'));
});

test('24. CLI zip321, ltv, and offline quote --json commands output valid structured JSON', () => {
  const cliPath = resolve('cli/noirfuel.mjs');
  const zipOut = JSON.parse(
    execFileSync(
      process.execPath,
      [
        cliPath,
        'zip321',
        '--to',
        SANDBOX_DEFAULT_ADDRESSES.shielded,
        '--amount',
        '0.2',
        '--memo',
        'CLI test',
        '--json',
      ],
      { encoding: 'utf8' }
    )
  );
  assert.equal(zipOut.audit.category, 'SHIELDED_ORCHARD');
  assert.equal(zipOut.parsed.primary.memo, 'CLI test');

  const ltvOut = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, 'ltv', '--zec', '1.5', '--ltv', '45', '--zec-price', '650', '--offline', '--json'],
      { encoding: 'utf8' }
    )
  );
  assert.equal(ltvOut.metrics.collateralUsd, 975);

  const quoteOut = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, 'quote', '--route', 'ZEC_TO_BNB_GAS', '--offline', '--json'],
      { encoding: 'utf8' }
    )
  );
  assert.equal(quoteOut.routeId, 'ZEC_TO_BNB_GAS');
  assert.ok(quoteOut.signature.startsWith('ed25519:'));
});

test('25. ZIP-321 enforces exact 512-byte multi-byte UTF-8 memo boundary', () => {
  // 🔐 is 4 UTF-8 bytes: 128 * 4 = 512 bytes (must succeed)
  const exact512 = '🔐'.repeat(128);
  const uri = encodeZip321({
    address: SANDBOX_DEFAULT_ADDRESSES.shielded,
    amount: '0.1',
    memo: exact512,
  });
  const parsed = parseZip321(uri);
  assert.equal(parsed.primary.memoBytes, 512);
  assert.equal(parsed.primary.memo, exact512);

  // 513 bytes must throw
  assert.throws(
    () =>
      encodeZip321({
        address: SANDBOX_DEFAULT_ADDRESSES.shielded,
        amount: '0.1',
        memo: `${exact512}a`,
      }),
    /512 UTF-8 bytes/
  );
});

test('26. ZIP-321 rejects malformed Base64URL padding, bad chars, and invalid lengths', () => {
  assert.throws(() => decodeBase64Url('SGVsbG8='), /base64url/i);
  assert.throws(() => decodeBase64Url('SGVs+bG8'), /base64url/i);
  assert.throws(() => decodeBase64Url('SGVs/bG8'), /base64url/i);
  assert.throws(() => decodeBase64Url('a'), /length/i);
});

test('27. ZIP-321 rejects unsupported req- params while keeping unknown optional params', () => {
  const withReq = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount=0.1&req-unknown=1`;
  assert.throws(() => parseZip321(withReq), /Unsupported required ZIP-321 parameter/);

  const withOpt = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount=0.1&x-channel=noirfuel`;
  const parsed = parseZip321(withOpt);
  assert.equal(parsed.primary.extra['x-channel'], 'noirfuel');
});

test('28. ZIP-321 rejects duplicate primary address, invalid paramIndex, and bad ZEC decimals', () => {
  const dup = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?address=${SANDBOX_DEFAULT_ADDRESSES.shielded}&amount=0.1`;
  assert.throws(() => parseZip321(dup), /Duplicate primary address/);

  const zeroIdx = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount.0=0.1`;
  assert.throws(() => parseZip321(zeroIdx), /Invalid ZIP-321 paramIndex/);

  const alphaIdx = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount.abc=0.1`;
  assert.throws(() => parseZip321(alphaIdx), /Invalid ZIP-321 paramIndex/);

  const nineDec = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount=0.123456789`;
  assert.throws(() => parseZip321(nineDec), /<= 8 decimal places/);

  const zeroAmt = `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount=0`;
  assert.throws(() => parseZip321(zeroAmt), /positive decimal/);
});

test('29. ZIP-321 classifier handles testnet Unified, Sapling, and transparent addresses', () => {
  const a1 = classifyZcashAddress(SAMPLE_UTEST);
  const a2 = classifyZcashAddress(SAMPLE_ZTEST);
  const a3 = classifyZcashAddress(SAMPLE_TM);

  assert.equal(a1.category, 'SHIELDED_ORCHARD');
  assert.equal(a1.network, 'testnet');
  assert.equal(a1.checksumValid, true);
  assert.equal(a2.category, 'SHIELDED_SAPLING');
  assert.equal(a2.network, 'testnet');
  assert.equal(a2.checksumValid, true);
  assert.equal(a3.category, 'TRANSPARENT_LEAK_WARNING');
  assert.equal(a3.network, 'testnet');
  assert.equal(a3.checksumValid, true);
});

test('30. Verified read-only live RPC snapshot covers BSC Mainnet (56) & Testnet (97) with $0 spend', () => {
  const snapPath = resolve('reports/live_rpc_snapshot.json');
  const snap = JSON.parse(readFileSync(snapPath, 'utf8'));
  assert.equal(snap.schema, 'noirfuel-live-rpc-snapshot/v1');
  assert.equal(snap.walletSpendUsd, 0);
  assert.equal(snap.networks.bscMainnet.status, 'ok');
  assert.equal(snap.networks.bscMainnet.chainId, 56);
  assert.ok(snap.networks.bscMainnet.blockNumber > 142_000_000);
  assert.equal(snap.networks.bscMainnet.mode, 'read-only-live-rpc');
  assert.equal(snap.networks.bscTestnet.status, 'ok');
  assert.equal(snap.networks.bscTestnet.chainId, 97);
  assert.ok(snap.networks.bscTestnet.blockNumber > 150_000_000);
  assert.equal(snap.networks.bscTestnet.mode, 'read-only-live-rpc');
});

test('31. Companion NoirGasVoucherEscrow.sol exposes atomic EIP-712 escrow & selective disclosure interface', () => {
  const sol = readFileSync(resolve('contracts/NoirGasVoucherEscrow.sol'), 'utf8');
  for (const symbol of [
    'contract NoirGasVoucherEscrow is EIP712, ReentrancyGuard',
    'function commitVoucher(',
    'function redeemVoucherBySig(',
    'function refundExpiredVoucher(',
    'function refundExpiredVoucherTo(',
    'function verifyComplianceDisclosure(',
    'nullifierUsed',
    'MAX_RELAYER_FEE_BPS',
  ]) {
    assert.ok(sol.includes(symbol), `Missing expected contract symbol: ${symbol}`);
  }
});

// --- Hardened Adversarial Security & Edge-Case Suite (Tests 32..58) ---

const mutateLastBechChar = (addr) => {
  const charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const last = addr.at(-1);
  return addr.slice(0, -1) + charset[(charset.indexOf(last) + 1) % charset.length];
};

const mutateLastB58Char = (addr) => {
  const b58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const last = addr.at(-1);
  return addr.slice(0, -1) + b58[(b58.indexOf(last) + 1) % b58.length];
};

test('32. classifyZcashAddress rejects corrupted Bech32m checksum on u1 and utest1', () => {
  const badU1 = mutateLastBechChar(SANDBOX_DEFAULT_ADDRESSES.shielded);
  const badUtest = mutateLastBechChar(SAMPLE_UTEST);
  assert.equal(classifyZcashAddress(SANDBOX_DEFAULT_ADDRESSES.shielded).checksumValid, true);
  assert.equal(classifyZcashAddress(badU1).valid, false);
  assert.match(classifyZcashAddress(badU1).warning, /Bech32m/i);
  assert.equal(classifyZcashAddress(badUtest).valid, false);
  assert.match(classifyZcashAddress(badUtest).warning, /Bech32m/i);
});

test('33. classifyZcashAddress rejects corrupted Bech32 checksum on zs1 and ztestsapling1', () => {
  const badZs1 = mutateLastBechChar(SAMPLE_SAPLING);
  const badZtest = mutateLastBechChar(SAMPLE_ZTEST);
  assert.equal(classifyZcashAddress(SAMPLE_SAPLING).checksumValid, true);
  assert.equal(classifyZcashAddress(badZs1).valid, false);
  assert.match(classifyZcashAddress(badZs1).warning, /Bech32/i);
  assert.equal(classifyZcashAddress(badZtest).valid, false);
  assert.match(classifyZcashAddress(badZtest).warning, /Bech32/i);
});

test('34. classifyZcashAddress verifies Base58Check checksums and version prefixes for t1/t3/tm/t2', () => {
  for (const [addr, net] of [
    [SANDBOX_DEFAULT_ADDRESSES.transparent, 'mainnet'],
    [SAMPLE_T3, 'mainnet'],
    [SAMPLE_TM, 'testnet'],
    [SAMPLE_T2, 'testnet'],
  ]) {
    const ok = classifyZcashAddress(addr);
    assert.equal(ok.valid, true, addr);
    assert.equal(ok.checksumValid, true, addr);
    assert.equal(ok.network, net, addr);
    assert.equal(ok.category, 'TRANSPARENT_LEAK_WARNING');
    const bad = classifyZcashAddress(mutateLastB58Char(addr));
    assert.equal(bad.valid, false, `corrupted ${addr}`);
    assert.equal(bad.checksumValid, false);
  }
  assert.equal(classifyZcashAddress('t1DerivedIdentitySandboxKey8ZcashNoirX').valid, false);
});

test('35. classifyZcashAddress rejects oversized UA, wrong-len Sapling, mixed-case, CRLF, and whitespace', () => {
  assert.equal(classifyZcashAddress(`u1${'q'.repeat(341)}`).valid, false);
  assert.equal(classifyZcashAddress(SAMPLE_SAPLING.slice(0, -1)).valid, false);
  assert.equal(classifyZcashAddress(`${SAMPLE_SAPLING}q`).valid, false);
  assert.equal(classifyZcashAddress(SANDBOX_DEFAULT_ADDRESSES.shielded.toUpperCase()).valid, false);
  assert.equal(classifyZcashAddress(`${SANDBOX_DEFAULT_ADDRESSES.shielded}\r\n`).valid, false);
  assert.equal(classifyZcashAddress(`u1\0${'q'.repeat(80)}`).valid, false);
  assert.equal(classifyZcashAddress(`u1 ${'q'.repeat(80)}`).valid, false);
});

test('36. decodeBase64Url rejects non-canonical trailing pad bits, oversized payloads, and invalid UTF-8', () => {
  assert.throws(() => decodeBase64Url('AB'), /trailing padding bits/i);
  assert.throws(() => decodeBase64Url('AAB'), /trailing padding bits/i);
  assert.throws(() => decodeBase64Url('A'.repeat(684)), /512 UTF-8 bytes/i);
  assert.throws(() => decodeBase64Url('_w'), /invalid|encoded/i); // 0xff invalid UTF-8
  assert.throws(() => decodeBase64Url(null), /base64url/i);
});

test('37. parseZip321 rejects CRLF, NUL, #fragment, extra ?, empty segments, and oversized URIs', () => {
  const u1 = SANDBOX_DEFAULT_ADDRESSES.shielded;
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1\r\n`), /control|CRLF/i);
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1\0`), /control|CRLF/i);
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1#frag`), /fragment/i);
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1?foo=bar`), /unexpected "\?"/i);
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1&&label=x`), /empty parameter/i);
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1&`), /empty parameter/i);
  assert.throws(() => parseZip321(`zcash:${u1}?label=${'a'.repeat(66000)}`), /maximum allowed length/i);
  assert.throws(() => parseZip321(`zcash: ${u1}?amount=0.1`), /whitespace/i);
});

test('38. parseZip321 rejects duplicate parameters to prevent payment smuggling', () => {
  const u1 = SANDBOX_DEFAULT_ADDRESSES.shielded;
  assert.throws(() => parseZip321(`zcash:${u1}?amount=0.1&amount=99.9`), /Duplicate/i);
  assert.throws(() => parseZip321(`zcash:${u1}?memo=YQ&memo=Yg`), /Duplicate/i);
  assert.throws(() => parseZip321(`zcash:${u1}?label=a&label=b`), /Duplicate/i);
  assert.throws(() => parseZip321(`zcash:${u1}?message=a&message=b`), /Duplicate/i);
  assert.throws(
    () => parseZip321(`zcash:${u1}?address.1=${SAMPLE_SAPLING}&address.1=${SAMPLE_SAPLING}`),
    /Duplicate/i
  );
  assert.throws(() => parseZip321(`zcash:${u1}?x-tag=1&x-tag=2`), /Duplicate/i);
});

test('39. parseZip321 blocks req- standard params, malformed keys, double dots, and prototype pollution', () => {
  const u1 = SANDBOX_DEFAULT_ADDRESSES.shielded;
  assert.throws(() => parseZip321(`zcash:${u1}?req-amount=1`), /Unsupported required/i);
  assert.throws(() => parseZip321(`zcash:${u1}?req-memo=YQ`), /Unsupported required/i);
  assert.throws(() => parseZip321(`zcash:${u1}?=bad`), /Invalid ZIP-321 parameter name/i);
  assert.throws(() => parseZip321(`zcash:${u1}?1bad=1`), /Invalid ZIP-321 parameter name/i);
  assert.throws(() => parseZip321(`zcash:${u1}?amount.1.2=0.1`), /Invalid ZIP-321 parameter key/i);
  assert.throws(() => parseZip321(`zcash:${u1}?__proto__=pollute`), /Invalid|Forbidden/i);
  assert.throws(() => parseZip321(`zcash:${u1}?constructor=pollute`), /Forbidden/i);
  assert.throws(() => parseZip321(`zcash:${u1}?prototype=pollute`), /Forbidden/i);
  assert.throws(() => parseZip321(`zcash:${u1}?req-__proto__=1`), /Invalid|Forbidden/i);
  assert.throws(() => parseZip321(`zcash:${u1}?req-constructor=1`), /Forbidden/i);
});

test('40. parseZip321 rejects malformed percent-encoding and encoded CRLF/NUL in label/message', () => {
  const u1 = SANDBOX_DEFAULT_ADDRESSES.shielded;
  assert.throws(() => parseZip321(`zcash:${u1}?label=%ZZ`), /percent-encoding/i);
  assert.throws(() => parseZip321(`zcash:${u1}?message=%E0%A4%A`), /percent-encoding/i);
  assert.throws(() => parseZip321(`zcash:${u1}?label=Hi%0D%0AEvil`), /control/i);
  assert.throws(() => parseZip321(`zcash:${u1}?message=Bad%00Byte`), /control/i);
  assert.throws(
    () => parseZip321(`zcash:${u1}?memo=${encodeBase64UrlNoPad('bad\x00memo')}`),
    /control/i
  );
});

test('41. parseZip321 rejects whitespace-padded, negative, -0, scientific, and >21M ZEC amounts', () => {
  const u1 = SANDBOX_DEFAULT_ADDRESSES.shielded;
  for (const bad of ['%200.1', ' 0.1', '-0.5', '-0', '1e-5', '21000000.00000001', '999999999']) {
    assert.throws(() => parseZip321(`zcash:${u1}?amount=${bad}`), /Invalid ZIP-321 amount/i, bad);
  }
});

test('42. encodeZip321 rejects control chars in label/message/memo, non-string memo, bad amounts, and >100 payments', () => {
  const u1 = SANDBOX_DEFAULT_ADDRESSES.shielded;
  assert.throws(() => encodeZip321({ address: u1, label: 'a\nb' }), /control/i);
  assert.throws(() => encodeZip321({ address: u1, message: 'a\rb' }), /control/i);
  assert.throws(() => encodeZip321({ address: u1, memo: 'a\x00b' }), /control/i);
  assert.throws(() => encodeZip321({ address: u1, memo: 'a\x1bb' }), /control/i);
  assert.throws(() => encodeZip321({ address: u1, memo: 12345 }), /UTF-8 string/i);
  assert.throws(() => encodeZip321({ address: u1, amount: Number.NaN }), /Invalid ZIP-321 amount/i);
  assert.throws(() => encodeZip321({ address: u1, amount: Infinity }), /Invalid ZIP-321 amount/i);
  assert.throws(() => encodeZip321({ address: u1, amount: -1 }), /Invalid ZIP-321 amount/i);
  const tooMany = Array.from({ length: 101 }, () => ({ address: u1, amount: '0.01' }));
  assert.throws(() => encodeZip321({ payments: tooMany }), /exceeds maximum/i);
});

test('43. encodeZip321 preserves multiline UTF-8 encrypted memo safely inside base64url', () => {
  const memo = 'Invoice #42\nLine 2\tPaid privately';
  const uri = encodeZip321({ address: SANDBOX_DEFAULT_ADDRESSES.shielded, amount: '0.5', memo });
  assert.equal(uri.includes('\n'), false);
  assert.equal(uri.includes('\t'), false);
  const parsed = parseZip321(uri);
  assert.equal(parsed.primary.memo, memo);
});

test('44. validateZecAmount enforces exact 21,000,000 ZEC supply cap and rejects coerced objects', () => {
  assert.equal(MAX_ZATOSHIS, 2_100_000_000_000_000n);
  assert.equal(validateZecAmount('21000000'), '21000000');
  assert.equal(validateZecAmount('21000000.00000000'), '21000000.00000000');
  assert.throws(() => validateZecAmount('21000000.00000001'), /21,000,000 ZEC/);
  assert.throws(() => validateZecAmount(['0.1']), /must be a positive decimal string/);
  assert.throws(() => validateZecAmount({ valueOf: () => 1 }), /must be a positive decimal string/);
  assert.throws(() => validateZecAmount(true), /must be a positive decimal string/);
});

test('45. parseDecimalUnits blocks silent truncation, negative/NaN/Infinity, zero, and bad decimals', () => {
  assert.throws(() => parseDecimalUnits('0.123456789', 8), /exceeds maximum precision/i);
  assert.throws(() => parseDecimalUnits('-0.1', 8), /Invalid positive decimal/);
  assert.throws(() => parseDecimalUnits('NaN', 8), /Invalid positive decimal/);
  assert.throws(() => parseDecimalUnits(Infinity, 18), /Invalid positive decimal/);
  assert.throws(() => parseDecimalUnits('0.00000000', 8), /rounds to 0/);
  assert.throws(() => parseDecimalUnits('1', -1), /Invalid token decimals/);
  assert.throws(() => parseDecimalUnits('1', 1.5), /Invalid token decimals/);
  assert.throws(() => parseDecimalUnits('1', 37), /Invalid token decimals/);
  assert.throws(() => parseDecimalUnits({}, 8), /Invalid positive decimal/);
});

test('46. computeBscGasRunway uses exact BigInt wei and rejects negative, NaN, and malformed inputs', () => {
  const exact = computeBscGasRunway({
    bnbAmount: '0.149545046205869802',
    existingBnbBalance: '0.000454953794130198',
    gasPriceWei: '50000000',
    bnbPriceUsd: 500,
  });
  assert.equal(exact.totalPostFundBnb, 0.15);
  assert.throws(
    () => computeBscGasRunway({ bnbAmount: '-1', gasPriceWei: '50000000', bnbPriceUsd: 500 }),
    /non-negative/i
  );
  assert.throws(
    () => computeBscGasRunway({ bnbAmount: 'NaN', gasPriceWei: '50000000', bnbPriceUsd: 500 }),
    /non-negative/i
  );
  assert.throws(
    () => computeBscGasRunway({ bnbAmount: 'Infinity', gasPriceWei: '50000000', bnbPriceUsd: 500 }),
    /non-negative/i
  );
  assert.throws(
    () => computeBscGasRunway({ bnbAmount: '0.1', gasPriceWei: '-5', bnbPriceUsd: 500 }),
    /Invalid gas price wei/i
  );
  assert.throws(
    () => computeBscGasRunway({ bnbAmount: '0.1', gasPriceWei: '1.5', bnbPriceUsd: 500 }),
    /Invalid gas price wei/i
  );
  assert.throws(
    () => computeBscGasRunway({ bnbAmount: '0.1', gasPriceWei: '50000000', bnbPriceUsd: -1 }),
    /Invalid BNB price/i
  );
});

test('47. resolveBridgeZecSettlementAddress rejects testnet transparent fallback on mainnet route', () => {
  const res = resolveBridgeZecSettlementAddress(SANDBOX_DEFAULT_ADDRESSES.shielded, SAMPLE_TM);
  assert.equal(res.bridgeAddress, 't1WuLTverQryX4sKQwP2C6CjQL4bB4U6Dc4');
  assert.equal(res.autoShieldRequired, true);
});

test('48. fetchLiveTokenPrices rejects non-array JSON payload and non-200 HTTP errors', async () => {
  await assert.rejects(
    () => fetchLiveTokenPrices({ fetchImpl: async () => ({ ok: true, async json() { return { bad: true }; } }) }),
    /expected array/i
  );
  await assert.rejects(
    () => fetchLiveTokenPrices({ fetchImpl: async () => ({ ok: false, status: 503 }) }),
    /503/
  );
});

test('49. fetchDryQuote guards prototype routeIds, slippageBps, falsy amount 0, and non-JSON 502 responses', async () => {
  const okMock = async () => ({ ok: true, status: 200, async json() { return LIVE_BASELINE_SNAPSHOT.quotes.ZEC_TO_BNB_GAS; } });
  for (const routeId of ['constructor', 'toString', '__proto__']) {
    await assert.rejects(
      () => fetchDryQuote({ routeId, recipientAddress: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e', fetchImpl: okMock }),
      /Unknown NoirFuel route/i
    );
  }
  await assert.rejects(
    () => fetchDryQuote({ routeId: 'ZEC_TO_BNB_GAS', slippageBps: -1, recipientAddress: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e', fetchImpl: okMock }),
    /slippageBps/i
  );
  await assert.rejects(
    () => fetchDryQuote({ routeId: 'ZEC_TO_BNB_GAS', slippageBps: 5001, recipientAddress: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e', fetchImpl: okMock }),
    /slippageBps/i
  );
  await assert.rejects(
    () => fetchDryQuote({ routeId: 'ZEC_TO_BNB_GAS', amountHuman: 0, recipientAddress: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e', fetchImpl: okMock }),
    /Invalid positive decimal/i
  );
  await assert.rejects(
    () =>
      fetchDryQuote({
        routeId: 'ZEC_TO_BNB_GAS',
        amountHuman: '0.1',
        recipientAddress: '0x742d35Cc6634C0532925a3b844Bc454e4438f44e',
        fetchImpl: async () => ({ ok: false, status: 502, async text() { return '<html>Bad Gateway</html>'; } }),
      }),
    /502/
  );
});

test('50. normalizeQuoteResult rejects unknown routeIds and sanitizes non-numeric fields without NaN', () => {
  assert.throws(() => normalizeQuoteResult('constructor', {}), /Unknown NoirFuel route/);
  const norm = normalizeQuoteResult('ZEC_TO_BNB_GAS', {
    quote: { amountInFormatted: 'bad', amountOutFormatted: 'nope', amountInUsd: 'NaN', amountOutUsd: undefined },
  });
  assert.equal(norm.amountInUsd, 0);
  assert.equal(norm.amountOutUsd, 0);
  assert.equal(norm.effectiveRate, 0);
  assert.equal(Number.isNaN(norm.impliedSpreadPct), false);
});

test('51. simulateZecCredit validates collateral bounds, liqThresh, asset prices, APR, and borrowAsset', () => {
  assert.throws(() => simulateZecCredit({ zecCollateral: -1 }), /ZEC collateral/);
  assert.throws(() => simulateZecCredit({ zecCollateral: 21_000_001 }), /ZEC collateral/);
  assert.throws(() => simulateZecCredit({ zecCollateral: Number.NaN }), /ZEC collateral/);
  assert.throws(() => simulateZecCredit({ ltvPercent: 50, liquidationThresholdPercent: 50 }), /Liquidation threshold/);
  assert.throws(() => simulateZecCredit({ liquidationThresholdPercent: 99 }), /Liquidation threshold/);
  assert.throws(() => simulateZecCredit({ bnbPriceUsd: 0 }), /BNB price/);
  assert.throws(() => simulateZecCredit({ usdtPriceUsd: -1 }), /USDT price/);
  assert.throws(() => simulateZecCredit({ borrowAprPercent: -2 }), /Borrow APR/);
  assert.throws(() => simulateZecCredit({ borrowAprPercent: 600 }), /Borrow APR/);
  assert.throws(() => simulateZecCredit({ borrowAsset: 'DOGE' }), /Unsupported borrow asset/);
});

test('52. installNoirSandboxProvider blocks negative balance inflation, NaN corruption, 0-sends, and >512B memos', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  const before = await ctrl.fetchBalance();

  for (const badAmt of ['-10', 'NaN', '0', '0.123456789', 'Infinity']) {
    await assert.rejects(
      () =>
        host.noirwallet.zcash.request({
          method: 'zcash_sendTransaction',
          params: [{ to: SANDBOX_DEFAULT_ADDRESSES.transparent, amount: badAmt, fundingSource: 'shielded' }],
        }),
      /Invalid transaction amount/i,
      badAmt
    );
  }
  await assert.rejects(
    () =>
      ctrl.sendShieldedTransaction({
        to: SANDBOX_DEFAULT_ADDRESSES.transparent,
        amount: '0.01',
        memo: 'x'.repeat(513),
      }),
    /512 UTF-8 bytes/i
  );

  const after = await ctrl.fetchBalance();
  assert.equal(after.shielded, before.shielded);
});

test('53. installNoirSandboxProvider rejects invalid signingMode, fundingSource, empty to, and bad init balances', async () => {
  const host = createSandboxWindowHost();
  assert.throws(() => installNoirSandboxProvider(host, { shieldedBalance: '-1' }), /Invalid shielded balance/);
  assert.throws(() => installNoirSandboxProvider(host, { transparentBalance: 'NaN' }), /Invalid transparent balance/);

  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider();
  await ctrl.connectWallet();
  await assert.rejects(
    () => host.noirwallet.zcash.request({ method: 'zcash_signMessage', params: ['hi', { signingMode: 'admin' }] }),
    /Unsupported Noir signingMode/
  );
  await assert.rejects(
    () =>
      host.noirwallet.zcash.request({
        method: 'zcash_sendTransaction',
        params: [{ to: '', amount: '0.01', fundingSource: 'shielded' }],
      }),
    /non-empty Zcash address/
  );
  await assert.rejects(
    () =>
      host.noirwallet.zcash.request({
        method: 'zcash_sendTransaction',
        params: [{ to: SANDBOX_DEFAULT_ADDRESSES.transparent, amount: '0.01', fundingSource: 'public' }],
      }),
    /Unsupported Noir fundingSource/
  );
});

test('54. installNoirSandboxProvider performs exact BigInt zatoshi accounting on shieldFunds and getMaxTransfer', async () => {
  const host = createSandboxWindowHost();
  const ctrl = createNoirFuelWalletController({ targetWindow: host, detectionTimeout: 30 });
  await ctrl.enableSandboxProvider({ shieldedBalance: '0.10000001', transparentBalance: '0.20000002' });
  await ctrl.connectWallet();
  const max = await host.noirwallet.zcash.request({
    method: 'zcash_getMaxTransfer',
    params: [{ fundingSource: 'shielded' }],
  });
  assert.equal(max.maxAmount, '0.09990001');
  const shieldTx = await host.noirwallet.zcash.request({ method: 'zcash_shieldFunds', params: [] });
  assert.ok(shieldTx.startsWith('sandbox_shield_'));
  const bal = await ctrl.fetchBalance();
  assert.equal(bal.transparent, '0.00000000');
  assert.equal(bal.shielded, '0.29990003');
  assert.equal(bal.total, '0.29990003');
});

test('55. CLI rejects prototype flags, falsy zeros, bad numerics, invalid asset, and missing flag values', () => {
  const cliPath = resolve('cli/noirfuel.mjs');
  const badInvocations = [
    ['quote', '--route', 'constructor', '--offline'],
    ['quote', '--__proto__=1', '--offline'],
    ['quote', '--amount', '0'],
    ['gas-check', '--bnb', '-1', '--offline'],
    ['gas-check', '--bnb', 'NaN', '--offline'],
    ['ltv', '--zec', '0', '--offline'],
    ['ltv', '--ltv', '-5', '--offline'],
    ['ltv', '--zec-price', 'abc', '--offline'],
    ['ltv', '--asset', 'DOGE', '--offline'],
    ['zip321', '--decode', '--json'],
  ];
  for (const args of badInvocations) {
    assert.throws(
      () => execFileSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', stdio: 'pipe' }),
      (err) => err.status === 1 && err.stderr.includes('"error"'),
      `expected CLI failure for: ${args.join(' ')}`
    );
  }
});

test('56. CLI zip321 refuses to silently drop --memo on transparent t1 and rejects CRLF decode URIs', () => {
  const cliPath = resolve('cli/noirfuel.mjs');
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [cliPath, 'zip321', '--to', SANDBOX_DEFAULT_ADDRESSES.transparent, '--amount', '0.1', '--memo', 'secret', '--json'],
        { encoding: 'utf8', stdio: 'pipe' }
      ),
    (err) => err.status === 1 && err.stderr.includes('cannot receive encrypted ZIP-321 memos')
  );
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [cliPath, 'zip321', '--decode', `zcash:${SANDBOX_DEFAULT_ADDRESSES.shielded}?amount=0.1\r\n`, '--json'],
        { encoding: 'utf8', stdio: 'pipe' }
      ),
    (err) => err.status === 1 && err.stderr.includes('control')
  );
});

test('57. Pure-JS SHA-256 Base58Check verifier catches single-char mutation across every transparent prefix', () => {
  const prefixes = [
    SANDBOX_DEFAULT_ADDRESSES.transparent,
    SAMPLE_T3,
    SAMPLE_TM,
    SAMPLE_T2,
  ];
  for (const addr of prefixes) {
    assert.equal(classifyZcashAddress(addr).valid, true);
    const mutatedMid =
      addr.slice(0, 10) + (addr[10] === 'a' ? 'b' : 'a') + addr.slice(11);
    assert.equal(classifyZcashAddress(mutatedMid).valid, false, `mid-mutation on ${addr}`);
  }
});

test('58. Verified fresh live RPC snapshot records block progression beyond prior baseline', () => {
  const snap = JSON.parse(readFileSync(resolve('reports/live_rpc_snapshot.json'), 'utf8'));
  assert.ok(snap.networks.bscMainnet.blockNumber >= 142_621_819);
  assert.ok(snap.networks.bscTestnet.blockNumber >= 151_747_042);
  assert.equal(snap.walletSpendUsd, 0);
});
