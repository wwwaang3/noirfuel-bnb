/**
 * Pure-ESM ZIP-321 Zcash Payment URI encoder, parser, validator & cryptographic address verifier.
 * Zero Node-only imports so browser, CLI, and node:test share one exact implementation.
 */

const BASE64URL_RE = /^[A-Za-z0-9\-_]*$/;
const ZEC_AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,8})?$/;
const PARAM_NAME_RE = /^[A-Za-z][A-Za-z0-9+\-]*$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const MEMO_BAD_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const WHITESPACE_RE = /\s/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STANDARD_KEYS = new Set(['address', 'amount', 'memo', 'label', 'message']);

export const MAX_MEMO_BYTES = 512;
const MAX_MEMO_B64_LEN = Math.ceil((MAX_MEMO_BYTES * 4) / 3); // 683 unpadded base64url chars
const MAX_URI_LENGTH = 65_536;
const MAX_PAYMENTS = 100;
export const ZATOSHIS_PER_ZEC = 100_000_000n;
export const MAX_ZATOSHIS = 21_000_000n * ZATOSHIS_PER_ZEC; // 21,000,000 ZEC supply cap

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_POLYMOD_GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const MAINNET_UNIFIED_RE = /^u1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,340}$/;
const MAINNET_SAPLING_RE = /^zs1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{75}$/;
const MAINNET_TRANSPARENT_RE = /^t(?:1|3)[1-9A-HJ-NP-Za-km-z]{32,34}$/;
const TESTNET_UNIFIED_RE = /^utest1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,340}$/;
const TESTNET_SAPLING_RE = /^ztestsapling1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{75}$/;
const TESTNET_TRANSPARENT_RE = /^(?:tm|t2)[1-9A-HJ-NP-Za-km-z]{32,34}$/;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(input) {
  const len = input.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((val, idx) => outView.setUint32(idx * 4, val, false));
  return out;
}

function bech32Polymod(values) {
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((b >>> i) & 1) chk ^= BECH32_POLYMOD_GEN[i];
    }
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function verifyBech32Family(addr, expectedHrp, expectedConst, { exactBytes = null } = {}) {
  const pos = addr.lastIndexOf('1');
  if (pos < 1 || pos + 7 > addr.length) return { ok: false, reason: 'Invalid Bech32 separator position' };
  const hrp = addr.slice(0, pos);
  if (hrp !== expectedHrp) return { ok: false, reason: `Unexpected HRP "${hrp}"` };

  const dataPart = addr.slice(pos + 1);
  const data = [];
  for (let i = 0; i < dataPart.length; i++) {
    const idx = BECH32_CHARSET.indexOf(dataPart[i]);
    if (idx === -1) return { ok: false, reason: 'Invalid Bech32 character' };
    data.push(idx);
  }
  const pm = bech32Polymod([...bech32HrpExpand(hrp), ...data]);
  if (pm !== expectedConst) {
    return {
      ok: false,
      reason:
        expectedConst === BECH32M_CONST
          ? 'Invalid Bech32m checksum (expected ZIP-316 Bech32m polymod)'
          : 'Invalid Bech32 checksum (expected Sapling Bech32 polymod)',
    };
  }

  // Canonical 5-to-8 conversion check (zero trailing pad bits, < 5 leftover bits)
  const payload5 = data.slice(0, -6);
  let acc = 0;
  let bits = 0;
  let byteCount = 0;
  for (const val of payload5) {
    acc = (acc << 5) | val;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      byteCount++;
    }
  }
  if (bits >= 5) {
    return { ok: false, reason: 'Non-canonical Bech32 padding length' };
  }
  const padMask = (1 << bits) - 1;
  if (bits > 0 && (acc & padMask) !== 0) {
    return { ok: false, reason: 'Non-zero Bech32 trailing padding bits' };
  }
  if (exactBytes !== null && byteCount !== exactBytes) {
    return { ok: false, reason: `Unexpected decoded length (${byteCount} bytes, expected ${exactBytes})` };
  }
  return { ok: true, byteCount };
}

function verifyBase58CheckTransparent(addr, expectedVersions) {
  let num = 0n;
  for (let i = 0; i < addr.length; i++) {
    const idx = BASE58_ALPHABET.indexOf(addr[i]);
    if (idx === -1) return { ok: false, reason: 'Invalid Base58 character' };
    num = num * 58n + BigInt(idx);
  }
  const bytes = [];
  while (num > 0n) {
    bytes.push(Number(num & 0xffn));
    num >>= 8n;
  }
  for (let i = 0; i < addr.length; i++) {
    if (addr[i] === '1') bytes.push(0);
    else break;
  }
  bytes.reverse();
  if (bytes.length !== 26) {
    return { ok: false, reason: `Invalid transparent address payload length (${bytes.length} bytes, expected 26)` };
  }
  const payload = new Uint8Array(bytes.slice(0, 22));
  const checksum = bytes.slice(22, 26);
  const digest = sha256Bytes(sha256Bytes(payload));
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== digest[i]) {
      return { ok: false, reason: 'Invalid Base58Check checksum' };
    }
  }
  const versionHex =
    payload[0].toString(16).padStart(2, '0') + payload[1].toString(16).padStart(2, '0');
  if (!expectedVersions.includes(versionHex)) {
    return { ok: false, reason: `Invalid Zcash transparent version bytes (0x${versionHex})` };
  }
  return { ok: true, versionHex };
}

function safeDecodeQueryComponent(raw, label) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new Error(`Malformed percent-encoding in ZIP-321 ${label}`);
  }
}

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
    if (c2 === -1 && (c1 & 0x0f) !== 0) {
      throw new Error('Non-canonical base64url trailing padding bits in ZIP-321 memo');
    }
    if (c2 !== -1 && c3 === -1 && (c2 & 0x03) !== 0) {
      throw new Error('Non-canonical base64url trailing padding bits in ZIP-321 memo');
    }
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 !== -1) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 !== -1) bytes.push(((c2 & 3) << 6) | c3);
  }
  return new Uint8Array(bytes);
}

export function decodeBase64Url(b64url) {
  if (typeof b64url !== 'string') {
    throw new Error('ZIP-321 memo must be valid unpadded base64url (no "=" padding)');
  }
  if (b64url.length > MAX_MEMO_B64_LEN) {
    throw new Error(
      `ZIP-321 memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes (base64url length ${b64url.length} > ${MAX_MEMO_B64_LEN})`
    );
  }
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
 * Classifies a Zcash address into privacy tiers with strict Bech32/Bech32m and Base58Check verification.
 */
export function classifyZcashAddress(address) {
  const invalid = (raw, warning) => ({
    address: raw,
    valid: false,
    category: 'INVALID',
    network: null,
    label: 'Invalid Zcash Address Format',
    privacyLevel: 'NONE',
    isShielded: false,
    supportsMemo: false,
    badgeTone: 'danger',
    checksumValid: false,
    warning,
  });

  if (typeof address !== 'string') {
    return invalid('', 'Enter a Zcash Unified (u1...), Sapling (zs1...), or Transparent (t1.../t3...) address.');
  }
  if (CONTROL_CHAR_RE.test(address)) {
    return invalid('', 'Zcash address must not contain control characters or newlines.');
  }
  const trimmed = address.trim();
  if (!trimmed) {
    return {
      ...invalid(
        '',
        'Enter a Zcash Unified (u1...), Sapling (zs1...), or Transparent (t1.../t3...) address.'
      ),
      label: 'Missing Zcash Address',
    };
  }
  if (WHITESPACE_RE.test(trimmed)) {
    return invalid(trimmed, 'Zcash address must not contain whitespace.');
  }

  if (MAINNET_UNIFIED_RE.test(trimmed) || TESTNET_UNIFIED_RE.test(trimmed)) {
    const isTestnet = trimmed.startsWith('utest1');
    const check = verifyBech32Family(trimmed, isTestnet ? 'utest' : 'u', BECH32M_CONST);
    if (!check.ok) {
      return invalid(trimmed, check.reason);
    }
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
      checksumValid: true,
      warning: null,
    };
  }

  if (MAINNET_SAPLING_RE.test(trimmed) || TESTNET_SAPLING_RE.test(trimmed)) {
    const isTestnet = trimmed.startsWith('ztestsapling1');
    const check = verifyBech32Family(
      trimmed,
      isTestnet ? 'ztestsapling' : 'zs',
      BECH32_CONST,
      { exactBytes: 43 }
    );
    if (!check.ok) {
      return invalid(trimmed, check.reason);
    }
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
      checksumValid: true,
      warning: null,
    };
  }

  if (MAINNET_TRANSPARENT_RE.test(trimmed) || TESTNET_TRANSPARENT_RE.test(trimmed)) {
    const isTestnet = trimmed.startsWith('tm') || trimmed.startsWith('t2');
    const expectedVersions = trimmed.startsWith('t1')
      ? ['1cb8']
      : trimmed.startsWith('t3')
        ? ['1cbd']
        : trimmed.startsWith('tm')
          ? ['1d25']
          : ['1cba'];
    const check = verifyBase58CheckTransparent(trimmed, expectedVersions);
    if (!check.ok) {
      return invalid(trimmed, check.reason);
    }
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
      checksumValid: true,
      warning:
        'Transparent t-addresses expose amounts and UTXO linkage publicly on-chain and cannot receive encrypted ZIP-321 memos. Route via u1/zs1 or shield immediately.',
    };
  }

  return invalid(trimmed, 'Unrecognized Zcash address prefix, casing, or length.');
}

/**
 * Validates a positive ZEC decimal string (or finite number) using exact BigInt zatoshis
 * against the 21,000,000 ZEC supply cap.
 */
export function validateZecAmount(amount, { allowTrim = true } = {}) {
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`Invalid ZIP-321 amount "${amount}": must be positive decimal with <= 8 decimal places`);
    }
    amount = String(amount);
  }
  if (typeof amount !== 'string') {
    throw new Error('Invalid ZIP-321 amount: must be a positive decimal string');
  }
  if (CONTROL_CHAR_RE.test(amount)) {
    throw new Error('Invalid ZIP-321 amount: contains control characters');
  }
  const str = allowTrim ? amount.trim() : amount;
  if (!ZEC_AMOUNT_RE.test(str)) {
    throw new Error(`Invalid ZIP-321 amount "${str}": must be positive decimal with <= 8 decimal places`);
  }
  const [whole, frac = ''] = str.split('.');
  const zatoshis = BigInt(whole) * ZATOSHIS_PER_ZEC + BigInt(frac.padEnd(8, '0'));
  if (zatoshis <= 0n) {
    throw new Error(`Invalid ZIP-321 amount "${str}": must be positive decimal with <= 8 decimal places`);
  }
  if (zatoshis > MAX_ZATOSHIS) {
    throw new Error(`Invalid ZIP-321 amount "${str}": exceeds maximum 21,000,000 ZEC supply`);
  }
  return str;
}

function appendPaymentParams(params, payment, paramIndex = 0) {
  if (!payment || typeof payment !== 'object') {
    throw new Error(`Invalid ZIP-321 payment object at index ${paramIndex}`);
  }
  const suffix = paramIndex === 0 ? '' : `.${paramIndex}`;
  const addrInfo = classifyZcashAddress(payment.address);
  if (!addrInfo.valid) {
    throw new Error(`Invalid Zcash address at payment ${paramIndex}: ${addrInfo.warning}`);
  }
  if (paramIndex > 0) {
    params.push([`address${suffix}`, addrInfo.address]);
  }
  if (payment.amount !== undefined && payment.amount !== null && payment.amount !== '') {
    params.push([`amount${suffix}`, validateZecAmount(payment.amount)]);
  }
  if (payment.memo !== undefined && payment.memo !== null && payment.memo !== '') {
    if (typeof payment.memo !== 'string') {
      throw new Error('ZIP-321 memo must be a UTF-8 string');
    }
    if (MEMO_BAD_CONTROL_RE.test(payment.memo)) {
      throw new Error('ZIP-321 memo contains disallowed control characters');
    }
    const byteLen = getUtf8ByteLength(payment.memo);
    if (byteLen > MAX_MEMO_BYTES) {
      throw new Error(`ZIP-321 memo exceeds ${MAX_MEMO_BYTES} UTF-8 bytes (${byteLen} bytes)`);
    }
    if (!addrInfo.supportsMemo) {
      throw new Error(
        `Transparent address ${addrInfo.address} cannot receive encrypted ZIP-321 memos; use a u1... or zs1... shielded address`
      );
    }
    params.push([`memo${suffix}`, encodeBase64UrlNoPad(payment.memo)]);
  }
  if (payment.label !== undefined && payment.label !== null && payment.label !== '') {
    const labelStr = String(payment.label);
    if (CONTROL_CHAR_RE.test(labelStr)) {
      throw new Error('ZIP-321 label must not contain control characters or newlines');
    }
    params.push([`label${suffix}`, encodeURIComponent(labelStr)]);
  }
  if (payment.message !== undefined && payment.message !== null && payment.message !== '') {
    const msgStr = String(payment.message);
    if (CONTROL_CHAR_RE.test(msgStr)) {
      throw new Error('ZIP-321 message must not contain control characters or newlines');
    }
    params.push([`message${suffix}`, encodeURIComponent(msgStr)]);
  }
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
  if (payments.length > MAX_PAYMENTS) {
    throw new Error(`ZIP-321 payment count (${payments.length}) exceeds maximum (${MAX_PAYMENTS})`);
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
 * Parses and strictly validates a ZIP-321 URI (single or multi-payment).
 */
export function parseZip321(uri) {
  if (typeof uri !== 'string' || !uri.startsWith('zcash:')) {
    throw new Error('ZIP-321 URI must start with "zcash:"');
  }
  if (uri.length > MAX_URI_LENGTH) {
    throw new Error(`ZIP-321 URI exceeds maximum allowed length (${MAX_URI_LENGTH} chars)`);
  }
  if (CONTROL_CHAR_RE.test(uri)) {
    throw new Error('ZIP-321 URI must not contain control characters or CRLF sequences');
  }
  if (uri.includes('#')) {
    throw new Error('ZIP-321 URI must not contain a fragment ("#")');
  }

  const rest = uri.slice('zcash:'.length);
  const qIdx = rest.indexOf('?');
  const pathAddress = qIdx === -1 ? rest : rest.slice(0, qIdx);
  const queryStr = qIdx === -1 ? '' : rest.slice(qIdx + 1);
  if (qIdx !== -1 && queryStr.includes('?')) {
    throw new Error('Malformed ZIP-321 URI: unexpected "?" in query string');
  }
  if (pathAddress && WHITESPACE_RE.test(pathAddress)) {
    throw new Error('Invalid Zcash address in ZIP-321 URI: contains whitespace');
  }

  const buckets = new Map();
  const seenKeys = new Map();
  const ensureBucket = (idx) => {
    if (!buckets.has(idx)) {
      buckets.set(idx, { index: idx });
      seenKeys.set(idx, new Set());
    }
    return buckets.get(idx);
  };

  if (pathAddress) {
    ensureBucket(0).address = pathAddress;
  }

  if (queryStr) {
    for (const part of queryStr.split('&')) {
      if (!part) {
        throw new Error('Malformed ZIP-321 query string: empty parameter segment');
      }
      const eq = part.indexOf('=');
      if (eq === -1) throw new Error(`Malformed ZIP-321 query parameter: "${part}"`);
      const rawKey = part.slice(0, eq);
      const rawVal = part.slice(eq + 1);

      const dotIdx = rawKey.indexOf('.');
      if (dotIdx !== -1 && rawKey.indexOf('.', dotIdx + 1) !== -1) {
        throw new Error(`Invalid ZIP-321 parameter key "${rawKey}"`);
      }
      const baseKey = dotIdx === -1 ? rawKey : rawKey.slice(0, dotIdx);
      const idxStr = dotIdx === -1 ? '0' : rawKey.slice(dotIdx + 1);
      if (!PARAM_NAME_RE.test(baseKey)) {
        throw new Error(`Invalid ZIP-321 parameter name "${baseKey}"`);
      }
      if (dotIdx !== -1 && (!/^[1-9]\d*$/.test(idxStr) || Number(idxStr) > 9999)) {
        throw new Error(`Invalid ZIP-321 paramIndex "${idxStr}" in "${rawKey}"`);
      }

      const isRequiredExt = baseKey.startsWith('req-');
      const cleanKey = isRequiredExt ? baseKey.slice(4) : baseKey;
      if (
        FORBIDDEN_KEYS.has(baseKey.toLowerCase()) ||
        FORBIDDEN_KEYS.has(cleanKey.toLowerCase())
      ) {
        throw new Error(`Forbidden ZIP-321 parameter name "${rawKey}"`);
      }
      if (isRequiredExt) {
        throw new Error(`Unsupported required ZIP-321 parameter "${rawKey}"`);
      }

      const idx = Number(idxStr);
      const bucket = ensureBucket(idx);
      const keySet = seenKeys.get(idx);

      if (cleanKey === 'address') {
        if ((idx === 0 && pathAddress) || keySet.has('address')) {
          throw new Error(
            idx === 0 && pathAddress
              ? 'Duplicate primary address in ZIP-321 URI'
              : `Duplicate ZIP-321 parameter "${rawKey}"`
          );
        }
        keySet.add('address');
        bucket.address = rawVal;
      } else if (cleanKey === 'amount') {
        if (keySet.has('amount')) {
          throw new Error(`Duplicate ZIP-321 parameter "${rawKey}"`);
        }
        keySet.add('amount');
        bucket.amount = validateZecAmount(rawVal, { allowTrim: false });
      } else if (cleanKey === 'memo') {
        if (keySet.has('memo')) {
          throw new Error(`Duplicate ZIP-321 parameter "${rawKey}"`);
        }
        keySet.add('memo');
        bucket.memoBase64Url = rawVal;
        bucket.memo = decodeBase64Url(rawVal);
        if (MEMO_BAD_CONTROL_RE.test(bucket.memo)) {
          throw new Error('ZIP-321 memo contains disallowed control characters');
        }
        bucket.memoBytes = getUtf8ByteLength(bucket.memo);
      } else if (cleanKey === 'label') {
        if (keySet.has('label')) {
          throw new Error(`Duplicate ZIP-321 parameter "${rawKey}"`);
        }
        keySet.add('label');
        const decodedLabel = safeDecodeQueryComponent(rawVal, 'label');
        if (CONTROL_CHAR_RE.test(decodedLabel)) {
          throw new Error('ZIP-321 label must not contain control characters or newlines');
        }
        bucket.label = decodedLabel;
      } else if (cleanKey === 'message') {
        if (keySet.has('message')) {
          throw new Error(`Duplicate ZIP-321 parameter "${rawKey}"`);
        }
        keySet.add('message');
        const decodedMsg = safeDecodeQueryComponent(rawVal, 'message');
        if (CONTROL_CHAR_RE.test(decodedMsg)) {
          throw new Error('ZIP-321 message must not contain control characters or newlines');
        }
        bucket.message = decodedMsg;
      } else if (!STANDARD_KEYS.has(cleanKey)) {
        if (keySet.has(`extra:${cleanKey}`)) {
          throw new Error(`Duplicate ZIP-321 parameter "${rawKey}"`);
        }
        keySet.add(`extra:${cleanKey}`);
        if (!bucket.extra) bucket.extra = Object.create(null);
        bucket.extra[cleanKey] = safeDecodeQueryComponent(rawVal, `parameter "${rawKey}"`);
      }
    }
  }

  if (buckets.size > MAX_PAYMENTS) {
    throw new Error(`ZIP-321 payment count (${buckets.size}) exceeds maximum (${MAX_PAYMENTS})`);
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
