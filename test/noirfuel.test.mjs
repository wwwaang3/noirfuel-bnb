import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  classifyZcashAddress,
  decodeBase64Url,
  encodeBase64UrlNoPad,
  encodeZip321,
  parseZip321,
} from '../src/core/zip321.mjs';
import { simulateZecCredit } from '../src/core/zecCreditDesk.mjs';
import { generateQrMatrix, renderQrSvg } from '../src/qr.mjs';
import { LIVE_BASELINE_SNAPSHOT } from '../src/core/liveSnapshot.mjs';

const SAMPLE_SAPLING =
  'zs1qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qurswpc8qursw9krx8s';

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
