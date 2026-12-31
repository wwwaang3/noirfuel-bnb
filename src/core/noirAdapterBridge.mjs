/**
 * Pure-ESM NoirWallet Adapter Bridge + Spec-Compliant Noir Sandbox Provider.
 * Integrates verified exports from @rhea-finance/zcash-wallet-adapter@0.2.12.
 * Zero Node-only imports (works identically in browser, CLI, and node:test).
 */

import {
  WalletMethodNotSupportedError,
  WalletReadyState,
  WalletStore,
} from '@rhea-finance/zcash-wallet-adapter/core';
import { NoirZcashWalletAdapter } from '@rhea-finance/zcash-wallet-adapter/noir-wallet';
import {
  createNoirZcashExecutor,
  createRheaZcashWalletAdapter,
  isTransparentZcashAddress,
} from '@rhea-finance/zcash-wallet-adapter/aggregation';

// Valid Bech32m-checksummed mainnet UA format fixture & Base58Check t1 sandbox fixtures (not funded wallets)
export const SANDBOX_DEFAULT_ADDRESSES = {
  shielded:
    'u1q8s9m2v7k4p6w0n3r5t8x2c4y6h8j0a2e4g6l8m0p2q4r6s8t0v2w4x6y8z0a2c4e6g8j0l2n4p6r8t0v2w4x6y8z0qqaxv65s',
  transparent: 't1WuLTverQryX4sKQwP2C6CjQL4bB4U6Dc4',
  derivedIdentityAddress: 't1gsNwN3qPGm8LjbmUS9YWrjo1dKmw2b7ew',
};

const SANDBOX_FEE_ZATOSHIS = 10_000n; // 0.00010000 ZEC
const ZATOSHIS_PER_ZEC = 100_000_000n;
const MAX_ZEC_ZATOSHIS = 21_000_000n * ZATOSHIS_PER_ZEC;
const MAX_MEMO_BYTES = 512;
const ZEC_DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/;

function toZatoshis(val, { allowZero = false, label = 'ZEC amount' } = {}) {
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error(`Invalid ${label}: must be a finite decimal`);
    val = String(val);
  }
  if (typeof val !== 'string') throw new Error(`Invalid ${label}: must be a decimal string`);
  const clean = val.trim();
  if (!ZEC_DECIMAL_RE.test(clean)) {
    throw new Error(`Invalid ${label} "${clean}": must be non-negative decimal with <= 8 decimal places`);
  }
  const [whole, frac = ''] = clean.split('.');
  const zats = BigInt(whole) * ZATOSHIS_PER_ZEC + BigInt(frac.padEnd(8, '0'));
  if (!allowZero && zats <= 0n) throw new Error(`Invalid ${label} "${clean}": must be greater than 0`);
  if (zats > MAX_ZEC_ZATOSHIS) throw new Error(`Invalid ${label} "${clean}": exceeds 21,000,000 ZEC cap`);
  return zats;
}

function formatZatoshis(zats) {
  const safe = zats < 0n ? 0n : zats;
  const whole = safe / ZATOSHIS_PER_ZEC;
  const frac = (safe % ZATOSHIS_PER_ZEC).toString().padStart(8, '0');
  return `${whole}.${frac}`;
}

function utf8Bytes(str) {
  return new TextEncoder().encode(String(str)).length;
}

function validateSigningMode(mode) {
  const resolved = mode === undefined ? 'current' : mode;
  if (resolved !== 'current' && resolved !== 'derived') {
    throw new Error(`Unsupported Noir signingMode "${String(resolved)}" (expected "current" or "derived")`);
  }
  return resolved;
}

function validateFundingSource(source) {
  const resolved = source === undefined ? 'shielded' : source;
  if (resolved !== 'shielded' && resolved !== 'transparent') {
    throw new Error(`Unsupported Noir fundingSource "${String(resolved)}" (expected "shielded" or "transparent")`);
  }
  return resolved;
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

/**
 * Pure-JS deterministic 64-hex digest fallback + WebCrypto helper (zero Node crypto import).
 */
async function digestHex(input) {
  const bytes = new TextEncoder().encode(String(input));
  if (globalThis.crypto?.subtle?.digest) {
    const hashBuf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (const b of bytes) {
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (b + 17), 0x85ebca6b) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0')
  ).repeat(4);
}

/**
 * Creates an in-memory window-like EventTarget host for Node CLI/test environments.
 */
export function createSandboxWindowHost() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEvent(evt) {
      const set = listeners.get(evt?.type);
      if (!set) return true;
      for (const fn of [...set]) {
        if (typeof fn === 'function') fn(evt);
        else if (typeof fn?.handleEvent === 'function') fn.handleEvent(evt);
      }
      return true;
    },
  };
}

/**
 * Installs a spec-compliant `window.noirwallet.zcash` provider matching
 * `@rhea-finance/zcash-wallet-adapter/dist/wallets/noir-wallet/NoirZcashWalletAdapter.js`.
 */
export function installNoirSandboxProvider(targetWindow, options = {}) {
  const win = targetWindow ?? (typeof window !== 'undefined' ? window : createSandboxWindowHost());
  const addresses = {
    shielded: options.shieldedAddress || SANDBOX_DEFAULT_ADDRESSES.shielded,
    transparent: options.transparentAddress || SANDBOX_DEFAULT_ADDRESSES.transparent,
  };
  let balanceZats = {
    shielded: toZatoshis(options.shieldedBalance ?? '1.84500000', {
      allowZero: true,
      label: 'shielded balance',
    }),
    transparent: toZatoshis(options.transparentBalance ?? '0.02500000', {
      allowZero: true,
      label: 'transparent balance',
    }),
  };
  const computeBalance = () => {
    const s = balanceZats.shielded;
    const t = balanceZats.transparent;
    const shieldedStr = formatZatoshis(s);
    const transparentStr = formatZatoshis(t);
    const total = formatZatoshis(s + t);
    const spendable = formatZatoshis(s > SANDBOX_FEE_ZATOSHIS ? s - SANDBOX_FEE_ZATOSHIS : 0n);
    return {
      transparent: transparentStr,
      shielded: shieldedStr,
      total,
      spendable,
      available: spendable,
      accounts: [
        {
          id: 'noir-account-0',
          walletId: 'noir-spec-sandbox',
          accountId: '0',
          balance: {
            transparent: transparentStr,
            shielded: shieldedStr,
            total,
            spendable,
            available: spendable,
          },
          synced: true,
        },
      ],
    };
  };

  let authorized = Boolean(options.preAuthorized ?? false);
  const history = [
    {
      txid: 'sandbox_zcash_orchard_prev_7f3c91a82e410d669f21d1b0a5e9c82a',
      type: 'shielded_receive',
      amount: '1.84500000',
      status: 'confirmed',
      timestamp: Date.now() - 3_600_000,
      memo: 'Initial Orchard shielded funding note (sandbox fixture)',
    },
  ];

  const eventHandlers = new Map();
  const emit = (event, payload) => {
    for (const fn of [...(eventHandlers.get(event) || [])]) {
      fn(payload);
    }
  };

  const accountsPayload = () => ({
    transparent: addresses.transparent,
    shielded: addresses.shielded,
    accounts: [
      {
        id: 'noir-account-0',
        label: 'Noir Shielded Primary (Spec Sandbox)',
        walletId: 'noir-spec-sandbox',
        accountId: '0',
        addresses: {
          transparent: addresses.transparent,
          shielded: addresses.shielded,
        },
      },
    ],
  });

  const resolveKey = async (signingMode = 'current') => {
    const seed = `noirfuel-pubkey:${signingMode}:${addresses.transparent}`;
    const hex = await digestHex(seed);
    const pubkey = `02${hex}`;
    const address =
      signingMode === 'derived'
        ? SANDBOX_DEFAULT_ADDRESSES.derivedIdentityAddress
        : addresses.transparent;
    return {
      pubkey,
      address,
      signingMode,
      ...(signingMode === 'derived' ? { originAddress: addresses.transparent } : {}),
    };
  };

  const provider = {
    on(event, handler) {
      if (!eventHandlers.has(event)) eventHandlers.set(event, new Set());
      eventHandlers.get(event).add(handler);
    },
    removeListener(event, handler) {
      eventHandlers.get(event)?.delete(handler);
    },
    async disconnect() {
      authorized = false;
      emit('disconnect');
    },
    async request({ method, params = [] }) {
      switch (method) {
        case 'zcash_requestAccounts':
          authorized = true;
          return accountsPayload();
        case 'zcash_getAccounts':
          return authorized ? accountsPayload() : null;
        case 'zcash_getAddresses':
          return accountsPayload();
        case 'zcash_getBalance':
          return computeBalance();
        case 'zcash_getPublicKey': {
          const mode = validateSigningMode(params?.[0]?.signingMode);
          return resolveKey(mode);
        }
        case 'zcash_signMessage': {
          const msg = params?.[0] ?? '';
          const mode = validateSigningMode(params?.[1]?.signingMode);
          const key = await resolveKey(mode);
          const sigHex = await digestHex(`noirfuel-sig:${mode}:${msg}`);
          return {
            signature: `noir-sandbox-sig-v1:${sigHex}`,
            pubkey: key.pubkey,
            address: key.address,
            signingMode: mode,
            ...(key.originAddress ? { originAddress: key.originAddress } : {}),
          };
        }
        case 'zcash_getMaxTransfer': {
          const req = params?.[0] || {};
          const source = validateFundingSource(req.fundingSource);
          const avail = formatZatoshis(
            balanceZats[source] > SANDBOX_FEE_ZATOSHIS
              ? balanceZats[source] - SANDBOX_FEE_ZATOSHIS
              : 0n
          );
          return { maxAmount: avail, fee: formatZatoshis(SANDBOX_FEE_ZATOSHIS) };
        }
        case 'zcash_sendTransaction': {
          const tx = params?.[0] || {};
          const source = validateFundingSource(tx.fundingSource);
          if (typeof tx.to !== 'string' || !tx.to.trim()) {
            throw new Error('Transaction recipient "to" must be a non-empty Zcash address');
          }
          if (tx.memo !== undefined && tx.memo !== null && tx.memo !== '') {
            if (typeof tx.memo !== 'string') throw new Error('Transaction memo must be a string');
            const memoLen = utf8Bytes(tx.memo);
            if (memoLen > MAX_MEMO_BYTES) {
              throw new Error(`Transaction memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes (${memoLen} bytes)`);
            }
          }
          const sendZats = toZatoshis(tx.amount, { allowZero: false, label: 'transaction amount' });
          const currentZats = balanceZats[source];
          if (sendZats + SANDBOX_FEE_ZATOSHIS > currentZats) {
            const err = new Error(`Insufficient ${source} ZEC balance in sandbox wallet`);
            err.code = 4001;
            throw err;
          }
          balanceZats = {
            ...balanceZats,
            [source]: currentZats - sendZats - SANDBOX_FEE_ZATOSHIS,
          };
          const amountFormatted = formatZatoshis(sendZats);
          const txHashHex = await digestHex(
            `noirfuel-tx:${Date.now()}:${tx.to}:${amountFormatted}:${tx.memo || ''}`
          );
          const txid = `sandbox_${txHashHex.slice(0, 56)}`;
          history.unshift({
            txid,
            type: source === 'shielded' ? 'shielded_send' : 'transparent_send',
            amount: amountFormatted,
            status: 'submitted_sandbox',
            timestamp: Date.now(),
            memo: tx.memo,
          });
          return txid;
        }
        case 'zcash_shieldFunds': {
          const tZats = balanceZats.transparent;
          if (tZats <= SANDBOX_FEE_ZATOSHIS) {
            throw new Error('No transparent funds above fee to shield');
          }
          const moved = tZats - SANDBOX_FEE_ZATOSHIS;
          balanceZats = {
            transparent: 0n,
            shielded: balanceZats.shielded + moved,
          };
          const txid = `sandbox_shield_${(await digestHex(`shield:${Date.now()}`)).slice(0, 48)}`;
          history.unshift({
            txid,
            type: 'shielding',
            amount: formatZatoshis(moved),
            status: 'submitted_sandbox',
            timestamp: Date.now(),
          });
          return txid;
        }
        case 'zcash_getTransactionHistory':
          return [...history];
        case 'zcash_disconnect':
          authorized = false;
          emit('disconnect');
          return true;
        default: {
          const err = new Error(`Unsupported Noir RPC method: ${method}`);
          err.code = 4200;
          throw err;
        }
      }
    },
  };

  const injected = {
    isNoirWallet: true,
    version: '0.9.4-spec-sandbox',
    __noirFuelSandbox: true,
    zcash: provider,
  };

  win.noirwallet = injected;
  if (typeof win.dispatchEvent === 'function' && typeof globalThis.Event === 'function') {
    win.dispatchEvent(new globalThis.Event('noirwallet#initialized'));
  } else if (typeof win.dispatchEvent === 'function') {
    win.dispatchEvent({ type: 'noirwallet#initialized' });
  }

  return {
    window: win,
    provider,
    injected,
    addresses,
    cleanup() {
      if (win.noirwallet === injected) {
        delete win.noirwallet;
      }
    },
  };
}

/**
 * High-level controller wrapping real `WalletStore` + `NoirZcashWalletAdapter`.
 */
export function createNoirFuelWalletController({
  targetWindow,
  storage,
  network = 'mainnet',
  detectionTimeout = 200,
} = {}) {
  const win = targetWindow ?? (typeof window !== 'undefined' ? window : createSandboxWindowHost());
  const store = new WalletStore({
    storage: storage ?? createMemoryStorage(),
    storageKey: 'noirfuel:lastConnectedWallet',
  });
  const noir = new NoirZcashWalletAdapter({
    network,
    window: win,
    detectionTimeout,
  });
  store.registerAdapter(noir);

  let sandboxHandle = null;

  const getProviderMode = () => {
    const w = win?.noirwallet;
    if (w?.isNoirWallet && w?.zcash) {
      return w.__noirFuelSandbox ? 'spec-sandbox-provider' : 'live-noir-extension';
    }
    return 'not-detected';
  };

  return {
    store,
    noir,
    windowHost: win,
    getProviderMode,
    async detectProvider() {
      const detected = await noir.detect();
      return {
        detected,
        readyState: noir.readyState,
        providerMode: getProviderMode(),
        extensionVersion: noir.extensionVersion,
      };
    },
    async enableSandboxProvider(options = {}) {
      sandboxHandle = installNoirSandboxProvider(win, options);
      await noir.detect();
      return {
        providerMode: getProviderMode(),
        readyState: noir.readyState,
        addresses: sandboxHandle.addresses,
      };
    },
    async connectWallet({ autoFallbackToSandbox = false } = {}) {
      const detected = await noir.detect();
      if (!detected && autoFallbackToSandbox) {
        sandboxHandle = installNoirSandboxProvider(win);
        await noir.detect();
      }
      await store.connect(noir.name);
      const balance = await noir.getBalance();
      return {
        providerMode: getProviderMode(),
        isConnected: noir.isConnected,
        address: noir.address,
        shieldedAddress: noir.shieldedAddress,
        transparentAddress: noir.transparentAddress,
        chainId: noir.chainId,
        balance,
        snapshot: store.getSnapshot(),
      };
    },
    async autoConnectWallet() {
      const restored = await store.autoConnect();
      return {
        restored: Boolean(restored),
        providerMode: getProviderMode(),
        isConnected: noir.isConnected,
        shieldedAddress: noir.shieldedAddress,
        transparentAddress: noir.transparentAddress,
      };
    },
    async disconnectWallet() {
      await store.disconnect();
      return store.getSnapshot();
    },
    async fetchBalance() {
      return noir.getBalance();
    },
    async signIdentityMessage(message, signingMode = 'derived') {
      const res = await noir.signMessage(message, { signingMode });
      return {
        ...res,
        providerMode: getProviderMode(),
      };
    },
    async sendShieldedTransaction({ to, amount, memo, fundingSource = 'shielded' }) {
      const validSource = validateFundingSource(fundingSource);
      toZatoshis(amount, { allowZero: false, label: 'transaction amount' });
      if (memo !== undefined && memo !== null && memo !== '') {
        if (typeof memo !== 'string') throw new Error('Transaction memo must be a string');
        const memoLen = utf8Bytes(memo);
        if (memoLen > MAX_MEMO_BYTES) {
          throw new Error(`Transaction memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes (${memoLen} bytes)`);
        }
      }
      const txid = await noir.signAndSendTransaction({
        to,
        amount,
        ...(memo ? { memo } : {}),
        fundingSource: validSource,
      });
      const updatedBalance = await noir.getBalance();
      return {
        txid,
        fundingSource: validSource,
        providerMode: getProviderMode(),
        updatedBalance,
      };
    },
    async testPcztGuard() {
      try {
        await noir.signTransaction({ pczt: '0xdeadbeef', network });
        return {
          guarded: false,
          errorName: null,
          message: 'Unexpectedly resolved',
        };
      } catch (err) {
        return {
          guarded: err instanceof WalletMethodNotSupportedError,
          errorName: err?.name || 'Error',
          errorCode: err?.code || null,
          message: err?.message || String(err),
        };
      }
    },
    async verifyRheaAggregationExecutor() {
      const rheaAdapter = createRheaZcashWalletAdapter(noir, {
        fundingSource: 'shielded',
        signingMode: 'derived',
      });
      const executor = createNoirZcashExecutor(noir, {
        fundingSource: 'shielded',
        signingMode: 'derived',
      });
      const chain = await rheaAdapter.getChain();
      const validT = isTransparentZcashAddress(SANDBOX_DEFAULT_ADDRESSES.transparent, noir.chainId);
      const rejectsU1 = isTransparentZcashAddress(SANDBOX_DEFAULT_ADDRESSES.shielded, noir.chainId);
      return {
        executorKinds: executor.kinds,
        signerChain: executor.signerChain,
        adapterChain: chain,
        validTransparentDepositAccepted: validT,
        shieldedAddressRejectedForDepositLeg: !rejectsU1,
      };
    },
  };
}

export {
  NoirZcashWalletAdapter,
  WalletMethodNotSupportedError,
  WalletReadyState,
  WalletStore,
};
