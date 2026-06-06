/**
 * Small statistics helpers, dependency-free.
 *
 * The reorder-point math (see ../inventory/reorder.ts) needs a service-level →
 * z-score conversion: "cover demand 95% of the time" means "hold safety stock
 * `z` standard deviations above mean demand", where `z` is the standard-normal
 * quantile for 0.95. We approximate the inverse normal CDF rather than ship a
 * stats dependency.
 */

/**
 * Inverse of the standard-normal CDF (the quantile function) via Acklam's
 * rational approximation — accurate to ~1e-9 over the open interval (0, 1).
 * Returns the z such that P(Z ≤ z) = p.
 */
export function invNormalCdf(p: number): number {
  if (p <= 0 || p >= 1) {
    throw new RangeError(`invNormalCdf expects 0 < p < 1, got ${p}`);
  }

  // Coefficients for Acklam's algorithm.
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];

  // Break-points dividing the tails from the central region.
  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
}

/**
 * Safety-stock multiplier `z` for a target cycle-service level (probability of
 * not stocking out during the replenishment lead time). 0.95 → ≈1.645.
 */
export function zForServiceLevel(serviceLevel: number): number {
  return invNormalCdf(serviceLevel);
}
