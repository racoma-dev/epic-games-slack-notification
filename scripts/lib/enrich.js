// Best-effort enrichment of the offers that are about to be notified.
//
// The provider lookup for ratings / list prices is optional: a failure must
// never cost us the notification, so every offer is sent either enriched or
// as it came in. The lookups run before the first Slack POST, which means a
// stalled details endpoint could otherwise delay every notification until the
// workflow timeout — hence the overall time budget.

import { fetchOfferDetails } from "../providers/epic-details.js";

export const DEFAULT_BUDGET_MS = 30_000;

/**
 * @typedef {import('../providers/epic.js').EpicOffer} Offer
 */

/**
 * @param {Offer[]} offers
 * @param {Object} [options]
 * @param {string} [options.locale="ja-JP"]
 * @param {string} [options.country="JP"]
 * @param {typeof fetchOfferDetails} [options.fetchDetails]  Inject for tests.
 * @param {number} [options.budgetMs]    Total time allowed for all lookups.
 * @param {() => number} [options.now]   Clock, injectable for tests.
 * @param {Pick<Console, "warn"|"info">} [options.logger]
 * @returns {Promise<Offer[]>}
 */
export async function enrichOffers(
  offers,
  {
    locale = "ja-JP",
    country = "JP",
    fetchDetails = fetchOfferDetails,
    budgetMs = DEFAULT_BUDGET_MS,
    now = Date.now,
    logger = console,
  } = {},
) {
  const list = offers ?? [];
  const deadline = now() + budgetMs;
  const enriched = [];
  let withDetails = 0;

  for (const offer of list) {
    let merged = offer;
    if (now() < deadline) {
      try {
        merged = mergeDetails(offer, await fetchDetails(offer, { locale, country, logger }));
      } catch (err) {
        logger.warn(
          `[enrich] details lookup failed for "${offer?.title ?? "unknown"}": ${err?.message ?? err}`,
        );
      }
    } else {
      logger.warn(
        `[enrich] details lookup skipped for "${offer?.title ?? "unknown"}": time budget exhausted`,
      );
    }
    if (merged !== offer) withDetails++;
    enriched.push(merged);
  }

  logger.info(`[enrich] details=${withDetails}/${list.length}`);
  return enriched;
}

/**
 * Pure: copy the offer and fill in only the details that were actually found.
 * A null detail must never overwrite a value the offer already carries.
 *
 * @param {Offer} offer
 * @param {import('../providers/epic-details.js').OfferDetails|null|undefined} details
 * @returns {Offer}
 */
export function mergeDetails(offer, details) {
  const rating = details?.rating;
  const originalPrice = details?.originalPrice;
  if (rating == null && originalPrice == null) return offer;

  const merged = { ...offer };
  if (rating != null) merged.rating = rating;
  if (originalPrice != null) {
    merged.originalPrice = originalPrice;
    if (details.currencyCode) merged.currencyCode = details.currencyCode;
  }
  return merged;
}
