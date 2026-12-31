/**
 * Pure-ESM ZEC-Backed BNB Chain Credit & Collateral Estimator.
 * Anchored to live ZEC / BNB / USDT spot prices with privacy-trail audit.
 */

export const CREDIT_DEFAULTS = {
  zecCollateral: 1.5,
  ltvPercent: 45,
  liquidationThresholdPercent: 75,
  borrowAprPercent: 4.2,
  borrowAsset: 'USDT',
};

/**
 * Computes borrowable BEP-20 USDT (or BNB) liquidity, health factor, liquidation price,
 * and shielded vs KYCed CEX funding privacy comparison.
 */
export function simulateZecCredit({
  zecCollateral = CREDIT_DEFAULTS.zecCollateral,
  ltvPercent = CREDIT_DEFAULTS.ltvPercent,
  liquidationThresholdPercent = CREDIT_DEFAULTS.liquidationThresholdPercent,
  zecPriceUsd = 667.49,
  bnbPriceUsd = 442.23,
  usdtPriceUsd = 0.9991,
  borrowAprPercent = CREDIT_DEFAULTS.borrowAprPercent,
  borrowAsset = 'USDT',
} = {}) {
  const zec = Number(zecCollateral);
  const ltv = Number(ltvPercent);
  const liqThresh = Number(liquidationThresholdPercent);
  const zecUsd = Number(zecPriceUsd);
  const bnbUsd = Number(bnbPriceUsd);
  const usdtUsd = Number(usdtPriceUsd);
  const apr = Number(borrowAprPercent);

  if (!Number.isFinite(zec) || zec <= 0 || zec > 21_000_000) {
    throw new Error('ZEC collateral must be a positive number <= 21,000,000');
  }
  if (!Number.isFinite(ltv) || ltv < 5 || ltv > 72) {
    throw new Error('Target LTV must be between 5% and 72%');
  }
  if (!Number.isFinite(liqThresh) || liqThresh <= ltv || liqThresh > 95) {
    throw new Error('Liquidation threshold must be greater than LTV and <= 95%');
  }
  if (!Number.isFinite(zecUsd) || zecUsd <= 0) {
    throw new Error('ZEC price must be positive');
  }
  if (!Number.isFinite(bnbUsd) || bnbUsd <= 0) {
    throw new Error('BNB price must be positive');
  }
  if (!Number.isFinite(usdtUsd) || usdtUsd <= 0) {
    throw new Error('USDT price must be positive');
  }
  if (!Number.isFinite(apr) || apr < 0 || apr > 500) {
    throw new Error('Borrow APR must be between 0% and 500%');
  }
  if (borrowAsset !== 'USDT' && borrowAsset !== 'BNB') {
    throw new Error(`Unsupported borrow asset "${borrowAsset}" (expected "USDT" or "BNB")`);
  }

  const collateralUsd = zec * zecUsd;
  const maxSafeBorrowUsd = collateralUsd * (65 / 100);
  const borrowUsd = collateralUsd * (ltv / 100);
  const borrowAssetPrice = borrowAsset === 'BNB' ? bnbUsd : usdtUsd;
  const borrowableAmount = borrowAssetPrice > 0 ? borrowUsd / borrowAssetPrice : 0;

  // Health factor: (Collateral USD * Liquidation Threshold) / Borrowed Debt USD
  const healthFactor = borrowUsd > 0 ? (collateralUsd * (liqThresh / 100)) / borrowUsd : 99;
  const liquidationPriceUsd = zec > 0 ? borrowUsd / (zec * (liqThresh / 100)) : 0;
  const drawdownToLiquidationPct =
    zecUsd > 0 ? Math.max(0, ((zecUsd - liquidationPriceUsd) / zecUsd) * 100) : 0;

  let riskBand = 'CONSERVATIVE';
  if (healthFactor < 1.35) riskBand = 'ELEVATED';
  else if (healthFactor < 1.75) riskBand = 'BALANCED';

  const annualInterestUsd = borrowUsd * (apr / 100);
  const monthlyInterestUsd = annualInterestUsd / 12;

  return {
    inputs: {
      zecCollateral: zec,
      ltvPercent: ltv,
      liquidationThresholdPercent: liqThresh,
      zecPriceUsd: zecUsd,
      bnbPriceUsd: bnbUsd,
      usdtPriceUsd: usdtUsd,
      borrowAprPercent: apr,
      borrowAsset,
    },
    metrics: {
      collateralUsd,
      borrowUsd,
      maxSafeBorrowUsd,
      borrowableAmount,
      borrowAsset,
      healthFactor,
      liquidationPriceUsd,
      drawdownToLiquidationPct,
      riskBand,
      annualInterestUsd,
      monthlyInterestUsd,
    },
    privacyComparison: [
      {
        vector: 'Origin Linkability',
        shieldedNoirRoute: 'Unlinked — funded from NoirWallet Orchard shielded pool (u1...) via 1Click solver settlement',
        cexKycRoute: 'Exposed — CEX withdrawal links KYC identity directly to your BNB Chain 0x address',
      },
      {
        vector: 'Destination Hygiene',
        shieldedNoirRoute: 'Fresh 0x BNB address seeded directly with gas + BEP-20 USDT without touching prior EVM history',
        cexKycRoute: 'Hot-wallet cluster attribution via centralized exchange withdrawal tags',
      },
      {
        vector: 'Capital Retention',
        shieldedNoirRoute: `Keep 100% ZEC upside (${zec.toFixed(2)} ZEC) while deploying $${borrowUsd.toFixed(2)} on BNB Chain`,
        cexKycRoute: 'Spot sale triggers taxable disposal or forfeits ZEC exposure',
      },
      {
        vector: 'Signing Identity',
        shieldedNoirRoute: 'NoirWallet derived signingMode isolates MCA identity key from primary t-address',
        cexKycRoute: 'Email/2FA/device KYC log retained off-chain',
      },
    ],
  };
}
