#!/usr/bin/env node
/**
 * Read-only live RPC snapshot for BSC Mainnet (Chain ID 56) & BSC Testnet (Chain ID 97).
 * Strictly $0.00 wallet spend: eth_chainId, eth_blockNumber, eth_gasPrice only.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { formatGwei } from 'viem';

const TARGETS = [
  {
    key: 'bscMainnet',
    name: 'BSC Mainnet',
    expectedChainId: 56,
    rpcs: ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com'],
  },
  {
    key: 'bscTestnet',
    name: 'BSC Testnet',
    expectedChainId: 97,
    rpcs: [
      'https://bsc-testnet-rpc.publicnode.com',
      'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
    ],
  },
];

async function rpcCall(url, method, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

async function probeNetwork(target) {
  let lastError = null;
  for (const rpcUrl of target.rpcs) {
    try {
      const started = Date.now();
      const [chainIdHex, blockHex, gasPriceHex] = await Promise.all([
        rpcCall(rpcUrl, 'eth_chainId'),
        rpcCall(rpcUrl, 'eth_blockNumber'),
        rpcCall(rpcUrl, 'eth_gasPrice'),
      ]);
      const latencyMs = Date.now() - started;
      const chainId = Number(BigInt(chainIdHex));
      const blockNumber = Number(BigInt(blockHex));
      const gasPriceWei = BigInt(gasPriceHex).toString();
      if (chainId !== target.expectedChainId) {
        throw new Error(`Chain ID mismatch: expected ${target.expectedChainId}, got ${chainId}`);
      }
      return {
        name: target.name,
        status: 'ok',
        mode: 'read-only-live-rpc',
        rpcUrl,
        chainId,
        blockNumber,
        gasPriceWei,
        gasPriceGwei: formatGwei(BigInt(gasPriceHex)),
        latencyMs,
      };
    } catch (err) {
      lastError = `${rpcUrl}: ${err.message}`;
    }
  }
  return {
    name: target.name,
    status: 'error',
    mode: 'read-only-live-rpc',
    error: lastError,
  };
}

async function main() {
  const results = {};
  for (const target of TARGETS) {
    results[target.key] = await probeNetwork(target);
  }

  const out = {
    schema: 'noirfuel-live-rpc-snapshot/v1',
    capturedAt: new Date().toISOString(),
    walletSpendUsd: 0,
    methods: ['eth_chainId', 'eth_blockNumber', 'eth_gasPrice'],
    networks: results,
  };

  const outPath = resolve('reports/live_rpc_snapshot.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(out, null, 2));

  if (results.bscMainnet.status !== 'ok') {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
