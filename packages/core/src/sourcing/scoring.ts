/**
 * Quote scoring — the "let the network find parts, then tell me which to pick"
 * piece. A composite score over price, speed, reliability and part condition,
 * normalised across the candidate set so the ranking is relative to what's
 * actually on offer. Surfaces a recommended quote without removing the buyer's
 * choice (the same pattern the dispatch router uses for providers).
 */

import type { ConditionCode } from "../domain/types.ts";
import type { RankableQuote } from "./types.ts";

export interface ScoreWeights {
  price: number;
  speed: number;
  reliability: number;
  condition: number;
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  price: 0.3,
  speed: 0.35, // for AOG, speed matters most
  reliability: 0.25,
  condition: 0.1,
};

const CONDITION_SCORE: Record<ConditionCode, number> = { NEW: 1, OH: 0.8, SV: 0.6, AR: 0.3 };

export interface ScoredQuote<T extends RankableQuote> {
  quote: T;
  score: number; // 0..1, higher is better
}

/** Rank quotes best-first by a weighted, set-normalised composite score. */
export function rankQuotes<T extends RankableQuote>(
  quotes: readonly T[],
  weights: ScoreWeights = DEFAULT_WEIGHTS,
): ScoredQuote<T>[] {
  if (quotes.length === 0) return [];

  const prices = quotes.map((q) => q.unitPrice);
  const leads = quotes.map((q) => q.leadTimeHours);
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const minL = Math.min(...leads);
  const maxL = Math.max(...leads);

  // Normalise so that *lower* price/lead → *higher* score (1 = best in set).
  const better = (v: number, min: number, max: number) => (max === min ? 1 : (max - v) / (max - min));

  return quotes
    .map((quote) => {
      const score =
        weights.price * better(quote.unitPrice, minP, maxP) +
        weights.speed * better(quote.leadTimeHours, minL, maxL) +
        weights.reliability * quote.reliability +
        weights.condition * (CONDITION_SCORE[quote.condition] ?? 0.5);
      return { quote, score: Math.round(score * 1000) / 1000 };
    })
    .sort((a, b) => b.score - a.score);
}
