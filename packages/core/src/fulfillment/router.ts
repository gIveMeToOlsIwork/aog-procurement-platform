/**
 * The logistics router: ask every provider for a quote, then pick the best one
 * that can actually meet the need. "Best" = soonest arrival, tie-broken by cost.
 * The same code path runs regardless of which providers exist — adding an
 * autonomous provider changes the candidate set, not this logic.
 */

import type { DispatchQuote, DispatchRequest, FulfillmentProvider } from "./provider.ts";

export async function quoteAll(
  providers: readonly FulfillmentProvider[],
  request: DispatchRequest,
): Promise<DispatchQuote[]> {
  return Promise.all(providers.map((p) => p.quote(request)));
}

/** Pick the best feasible quote, or undefined if none can serve the request. */
export function selectBest(quotes: readonly DispatchQuote[]): DispatchQuote | undefined {
  return quotes
    .filter((q) => q.feasible && q.estimatedArrival)
    .sort((a, b) => {
      const byEta = a.estimatedArrival!.getTime() - b.estimatedArrival!.getTime();
      if (byEta !== 0) return byEta;
      return (a.costEstimate ?? Infinity) - (b.costEstimate ?? Infinity);
    })[0];
}

/** Convenience: quote everyone and return both the ranked quotes and the winner. */
export async function route(
  providers: readonly FulfillmentProvider[],
  request: DispatchRequest,
): Promise<{ quotes: DispatchQuote[]; best?: DispatchQuote }> {
  const quotes = await quoteAll(providers, request);
  return { quotes, best: selectBest(quotes) };
}
