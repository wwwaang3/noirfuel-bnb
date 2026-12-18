/**
 * Pure-ESM ZIP-321 Zcash Payment URI encoder, parser, validator & address privacy classifier.
 * Zero Node-only imports so browser, CLI, and node:test share one exact implementation.
 */

const BASE64URL_RE = /^[A-Za-z0-9\-_]*$/;
const ZEC_AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/;
const MAX_MEMO_BYTES = 512;

const MAINNET_UNIFIED_RE = /^u1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/;
const MAINNET_SAPLING_RE = /^zs1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{70,}$/;
const MAINNET_TRANSPARENT_RE = /^t(?:1|3)[1-9A-HJ-NP-Za-km-z]{32,34}$/;
const TESTNET_UNIFIED_RE = /^utest1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/;
const TESTNET_SAPLING_RE = /^ztestsapling1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{70,}$/;
const TESTNET_TRANSPARENT_RE = /^(?:tm|t2)[1-9A-HJ-NP-Za-km-z]{32,34}$/;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function encodeBase64UrlNoPad(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(triplet >> 18) & 63];
    out += B64_ALPHABET[(triplet >> 12) & 63];
    if (hasB1) out += B64_ALPHABET[(triplet >> 6) & 63];
    if (hasB2) out += B64_ALPHABET[triplet & 63];
  }
  return out;
}

export function decodeBase64UrlToBytes(b64url) {
  if (typeof b64url !== 'string' || !BASE64URL_RE.test(b64url)) {
    throw new Error('ZIP-321 memo must be valid unpadded base64url (no "=" padding)');
  }
  if (b64url.length % 4 === 1) {
    throw new Error('Invalid base64url length in ZIP-321 memo');
  }
  const bytes = [];
  for (let i = 0; i < b64url.length; i += 4) {
    const c0 = B64_ALPHABET.indexOf(b64url[i]);
    const c1 = B64_ALPHABET.indexOf(b64url[i + 1]);
    const c2 = i + 2 < b64url.length ? B64_ALPHABET.indexOf(b64url[i + 2]) : -1;
    const c3 = i + 3 < b64url.length ? B64_ALPHABET.indexOf(b64url[i + 3]) : -1;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 !== -1) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 !== -1) bytes.push(((c2 & 3) << 6) | c3);
  }
  return new Uint8Array(bytes);
}

export function decodeBase64Url(b64url) {
  const bytes = decodeBase64UrlToBytes(b64url);
  if (bytes.length > MAX_MEMO_BYTES) {
    throw new Error(`ZIP-321 memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes (${bytes.length} bytes)`);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function getUtf8ByteLength(text) {
  if (!text) return 0;
  return new TextEncoder().encode(String(text)).length;
}

/**
 * Classifies a Zcash address into privacy tiers for checkout and cross-chain auditing.
 */
export function classifyZcashAddress(address) {
  const trimmed = typeof address === 'string' ? address.trim() : '';
  if (!trimmed) {
    return {
      address: '',
      valid: false,
      category: 'INVALID',
      network: null,
      label: 'Missing Zcash Address',
      privacyLevel: 'NONE',
      isShielded: false,
      supportsMemo: false,
      badgeTone: 'danger',
      warning: 'Enter a Zcash Unified (u1...), Sapling (zs1...), or Transparent (t1.../t3...) address.',
    };
  }
  if (MAINNET_UNIFIED_RE.test(trimmed) || TESTNET_UNIFIED_RE.test(trimmed)) {
    const isTestnet = trimmed.startsWith('utest1');
    return {
      address: trimmed,
      valid: true,
      category: 'SHIELDED_ORCHARD',
      network: isTestnet ? 'testnet' : 'mainnet',
      label: 'Unified Shielded (Orchard / Sapling)',
      privacyLevel: 'HIGH',
      isShielded: true,
      supportsMemo: true,
      badgeTone: 'emerald',
      warning: null,
    };
  }
  if (MAINNET_SAPLING_RE.test(trimmed) || TESTNET_SAPLING_RE.test(trimmed)) {
    const isTestnet = trimmed.startsWith('ztestsapling1');
    return {
      address: trimmed,
      valid: true,
      category: 'SHIELDED_SAPLING',
      network: isTestnet ? 'testnet' : 'mainnet',
      label: 'Sapling Shielded (zs1)',
      privacyLevel: 'HIGH',
      isShielded: true,
      supportsMemo: true,
      badgeTone: 'emerald',
      warning: null,
    };
  }
  if (MAINNET_TRANSPARENT_RE.test(trimmed) || TESTNET_TRANSPARENT_RE.test(trimmed)) {
    const isTestnet = trimmed.startsWith('tm') || trimmed.startsWith('t2');
    return {
      address: trimmed,
      valid: true,
      category: 'TRANSPARENT_LEAK_WARNING',
      network: isTestnet ? 'testnet' : 'mainnet',
      label: 'Transparent Address (Public Trail Warning)',
      privacyLevel: 'LOW',
      isShielded: false,
      supportsMemo: false,
      badgeTone: 'danger',
      warning:
        'Transparent t-addresses expose amounts and UTXO linkage publicly on-chain and cannot receive encrypted ZIP-321 memos. Route via u1/zs1 or shield immediately.',
    };
  }
  return {
    address: trimmed,
    valid: false,
    category: 'INVALID',
    network: null,
    label: 'Invalid Zcash Address Format',
    privacyLevel: 'NONE',
    isShielded: false,
    supportsMemo: false,
    badgeTone: 'danger',
    warning: 'Unrecognized Zcash address prefix or length.',
  };
}

export function validateZecAmount(amount) {
  const str = String(amount ?? '').trim();
  if (!ZEC_AMOUNT_RE.test(str) || Number(str) <= 0) {
    throw new Error(`Invalid ZIP-321 amount "${str}": must be positive decimal with <= 8 decimal places`);
  }
  return str;
}

function appendPaymentParams(params, payment, paramIndex = 0) {
  const suffix = paramIndex === 0 ? '' : `.${paramIndex}`;
  const addrInfo = classifyZcashAddress(payment.address);
  if (!addrInfo.valid) {
    throw new Error(`Invalid Zcash address at payment ${paramIndex}: ${addrInfo.warning}`);
  }
  if (paramIndex > 0) {
    params.push([`address${suffix}`, addrInfo.address]);
  }
  if (payment.amount !== undefined && payment.amount !== '') {
    params.push([`amount${suffix}`, validateZecAmount(payment.amount)]);
  }
  if (payment.memo !== undefined && payment.memo !== '') {
    const memoText = String(payment.memo);
    const byteLen = getUtf8ByteLength(memoText);
    if (byteLen > MAX_MEMO_BYTES) {
      throw new Error(`ZIP-321 memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes (${byteLen} bytes)`);
    }
    if (!addrInfo.supportsMemo) {
      throw new Error(
        `Transparent address ${addrInfo.address} cannot receive encrypted ZIP-321 memos; use a u1... or zs1... shielded address`
      );
    }
    params.push([`memo${suffix}`, encodeBase64UrlNoPad(memoText)]);
  }
  if (payment.label) {
    params.push([`label${suffix}`, encodeQueryValue(String(payment.label))]);
  }
  if (payment.message) {
    params.push([`message${suffix}`, encodeQueryValue(String(payment.message))]);
  }
}

function encodeQueryValue(val) {
  return encodeURIComponent(val).replace(/%20/g, '%20');
}

/**
 * Encodes a single payment or multi-payment array into a strict ZIP-321 `zcash:` URI.
 * Accepts `{ address, amount, memo, label, message }` OR `{ payments: [...] }`.
 */
export function encodeZip321(input) {
  const payments = Array.isArray(input?.payments)
    ? input.payments
    : Array.isArray(input)
      ? input
      : [input];

  if (payments.length === 0 || !payments[0]?.address) {
    throw new Error('ZIP-321 requires at least one payment with a valid Zcash address');
  }

  const primaryAddr = classifyZcashAddress(payments[0].address);
  if (!primaryAddr.valid) {
    throw new Error(`Invalid primary Zcash address: ${primaryAddr.warning}`);
  }

  const queryPairs = [];
  payments.forEach((payment, idx) => {
    appendPaymentParams(queryPairs, payment, idx);
  });

  const query = queryPairs.map(([k, v]) => `${k}=${v}`).join('&');
  return query ? `zcash:${primaryAddr.address}?${query}` : `zcash:${primaryAddr.address}`;
}

/**
 * Parses and validates a ZIP-321 URI (single or multi-payment).
 */
export function parseZip321(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('zcash:')) {
    throw new Error('ZIP-321 URI must start with "zcash:"');
  }
  const rest = uri.slice('zcash:'.length);
  const qIdx = rest.indexOf('?');
  const pathAddress = (qIdx === -1 ? rest : rest.slice(0, qIdx)).trim();
  const queryStr = qIdx === -1 ? '' : rest.slice(qIdx + 1);

  const buckets = new Map();
  const ensureBucket = (idx) => {
    if (!buckets.has(idx)) buckets.set(idx, { index: idx });
    return buckets.get(idx);
  };

  if (pathAddress) {
    ensureBucket(0).address = pathAddress;
  }

  if (queryStr) {
    for (const part of queryStr.split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      if (eq === -1) throw new Error(`Malformed ZIP-321 query parameter: "${part}"`);
      const rawKey = part.slice(0, eq);
      const rawVal = part.slice(eq + 1);

      const dotIdx = rawKey.indexOf('.');
      const baseKey = dotIdx === -1 ? rawKey : rawKey.slice(0, dotIdx);
      const idxStr = dotIdx === -1 ? '0' : rawKey.slice(dotIdx + 1);
      if (dotIdx !== -1 && (!/^[1-9]\d*$/.test(idxStr) || Number(idxStr) > 9999)) {
        throw new Error(`Invalid ZIP-321 paramIndex "${idxStr}" in "${rawKey}"`);
      }
      const idx = Number(idxStr);
      const bucket = ensureBucket(idx);
      const reqRequired = !baseKey.startsWith('req-');
      const cleanKey = reqRequired ? baseKey : baseKey.slice(4);

      if (cleanKey === 'address') {
        if (bucket.address && idx === 0 && pathAddress) {
          throw new Error('Duplicate primary address in ZIP-321 URI');
        }
        bucket.address = rawVal;
      } else if (cleanKey === 'amount') {
        bucket.amount = validateZecAmount(rawVal);
      } else if (cleanKey === 'memo') {
        bucket.memoBase64Url = rawVal;
        bucket.memo = decodeBase64Url(rawVal);
        bucket.memoBytes = getUtf8ByteLength(bucket.memo);
      } else if (cleanKey === 'label') {
        bucket.label = decodeURIComponent(rawVal);
      } else if (cleanKey === 'message') {
        bucket.message = decodeURIComponent(rawVal);
      } else if (reqRequired && !['address', 'amount', 'memo', 'label', 'message'].includes(cleanKey)) {
        // Ignore optional unknown parameters per ZIP-321 unless prefixed with req-
        bucket.extra = { ...(bucket.extra || {}), [cleanKey]: decodeURIComponent(rawVal) };
      } else {
        throw new Error(`Unsupported required ZIP-321 parameter "${rawKey}"`);
      }
    }
  }

  const payments = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, p]) => {
      const audit = classifyZcashAddress(p.address);
      if (!audit.valid) {
        throw new Error(`Invalid Zcash address in ZIP-321 URI (index ${p.index}): ${audit.warning}`);
      }
      if (p.memo !== undefined && !audit.supportsMemo) {
        throw new Error(
          `ZIP-321 memo present for transparent address ${audit.address}; transparent outputs cannot hold encrypted memos`
        );
      }
      return {
        ...p,
        address: audit.address,
        privacyAudit: audit,
      };
    });

  if (payments.length === 0) {
    throw new Error('ZIP-321 URI contains no payment entries');
  }

  return {
    scheme: 'zcash',
    uri,
    isMultiPayment: payments.length > 1,
    paymentCount: payments.length,
    primary: payments[0],
    payments,
    allShielded: payments.every((p) => p.privacyAudit.isShielded),
  };
}
