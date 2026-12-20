// Epic Games Store product details for offers that are about to be notified.
//
// `freeGamesPromotions` only carries the promotion itself. Two parts of the
// Slack message need the *product* behind the offer:
//   - the Epic player rating (average out of 5)
//   - the list price, which holiday vault giveaways report as 0
// Both live behind Epic's storefront GraphQL API. Vault giveaways are listed
// under the shared free-games namespace, which has neither ratings nor a
// price, so the product page slug is resolved to the real sandbox / offer
// first.
//
// Enrichment is best effort and never throws: anything unavailable comes back
// as null, the reason is logged, and the caller notifies without it.

import { EpicFetchError, EpicResponseError } from "../lib/errors.js";

// Public storefront GraphQL endpoint. The older `graphql.epicgames.com` host
// now answers 404/410 for these queries.
const DEFAULT_ENDPOINT = "https://launcher.store.epicgames.com/graphql";

// The endpoint is unauthenticated but sits behind a filter that answers 403
// (a Cloudflare challenge page) to every User-Agent except the launcher's.
// This is the same string open-source launchers use; a 403 is handled as a
// failed lookup, so the notification still goes out without the extras.
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) EpicGamesLauncher";

// A stalled lookup must not hold up the notification until the workflow
// timeout; give up and send without the extras.
const REQUEST_TIMEOUT_MS = 10_000;

const MAPPING_QUERY = `query getMappingByPageSlug($pageSlug: String!) {
  StorePageMapping {
    mapping(pageSlug: $pageSlug) {
      sandboxId
      mappings { offerId }
    }
  }
}`;

const RATING_QUERY = `query getProductResult($sandboxId: String!, $locale: String!) {
  RatingsPolls {
    getProductResult(sandboxId: $sandboxId, locale: $locale) {
      averageRating
    }
  }
}`;

const PRICE_QUERY = `query getCatalogOffer($sandboxId: String!, $offerId: String!, $locale: String, $country: String!) {
  Catalog {
    catalogOffer(namespace: $sandboxId, id: $offerId, locale: $locale) {
      title
      price(country: $country) {
        totalPrice { originalPrice currencyCode }
      }
    }
  }
}`;

/**
 * @typedef {import('./epic.js').EpicOffer} Offer
 */

/**
 * @typedef {Object} OfferDetails
 * @property {number|null} rating         Epic player rating, average out of 5
 * @property {number|null} originalPrice  List price in minor units, when the offer itself has none
 * @property {string|null} currencyCode   Currency for `originalPrice`
 */

/**
 * Look up the rating and, when the offer carries no list price of its own,
 * the list price of the product page it points at. Never throws.
 *
 * @param {Offer} offer
 * @param {Object} [options]
 * @param {string} [options.locale="ja-JP"]
 * @param {string} [options.country="JP"]
 * @param {string} [options.endpoint]
 * @param {typeof fetch} [options.fetchImpl]   Inject for tests.
 * @param {Pick<Console, "error"|"warn"|"info">} [options.logger]
 * @returns {Promise<OfferDetails>}
 */
export async function fetchOfferDetails(
  offer,
  {
    locale = "ja-JP",
    country = "JP",
    endpoint = DEFAULT_ENDPOINT,
    fetchImpl = fetch,
    logger = console,
  } = {},
) {
  const ctx = { locale, country, endpoint, fetchImpl, logger, unavailable: false };
  const details = { rating: null, originalPrice: null, currencyCode: null };
  const title = offer?.title ?? "unknown";

  const pageSlug = stringOrNull(offer?.productSlug);
  const product = pageSlug
    ? await attempt(ctx, "page mapping", () => fetchMapping(pageSlug, ctx))
    : null;

  // Without a page mapping the offer's own namespace is still the right
  // sandbox for a regular (non-vault) offer.
  const sandboxId = product?.sandboxId ?? stringOrNull(offer?.productId);
  if (sandboxId) {
    details.rating = await attempt(ctx, "rating", () => fetchRating(sandboxId, ctx));
  }

  if (!(offer?.originalPrice > 0)) {
    if (product?.sandboxId && product.offerId) {
      const listPrice = await attempt(ctx, "list price", () =>
        fetchListPrice(product.sandboxId, product.offerId, offer?.title, ctx),
      );
      if (listPrice) {
        details.originalPrice = listPrice.originalPrice;
        details.currencyCode = listPrice.currencyCode ?? stringOrNull(offer?.currencyCode);
      }
    } else {
      // The offer's own ids are the giveaway slot, not the product, so they
      // are never used to look up a price.
      logger.warn(
        `[epic-details] list price skipped for "${title}": no product page with an offer for "${pageSlug ?? "(no slug)"}"`,
      );
    }
  }

  return details;
}

/**
 * Run one lookup step. A failure is logged and turned into null so the
 * results already gathered are kept. Once the endpoint itself has failed
 * (transport / unparseable response) the remaining steps are skipped.
 */
async function attempt(ctx, label, run) {
  if (ctx.unavailable) {
    ctx.logger.warn(`[epic-details] ${label} skipped: the details endpoint is not responding`);
    return null;
  }
  try {
    return await run();
  } catch (err) {
    ctx.logger.warn(`[epic-details] ${label} lookup failed: ${err?.message ?? err}`);
    if (err instanceof EpicFetchError || err instanceof EpicResponseError) {
      ctx.unavailable = true;
    }
    return null;
  }
}

async function fetchMapping(pageSlug, ctx) {
  const data = await graphql(MAPPING_QUERY, { pageSlug }, ctx, "page mapping");
  const mapping = data?.StorePageMapping?.mapping;
  const sandboxId = stringOrNull(mapping?.sandboxId);
  if (!sandboxId) return null;
  return { sandboxId, offerId: stringOrNull(mapping?.mappings?.offerId) };
}

async function fetchRating(sandboxId, ctx) {
  const data = await graphql(
    RATING_QUERY,
    { sandboxId, locale: ctx.locale },
    ctx,
    "rating",
  );
  const rating = data?.RatingsPolls?.getProductResult?.averageRating;
  return typeof rating === "number" && Number.isFinite(rating) && rating > 0 && rating <= 5
    ? rating
    : null;
}

async function fetchListPrice(sandboxId, offerId, expectedTitle, ctx) {
  const data = await graphql(
    PRICE_QUERY,
    { sandboxId, offerId, locale: ctx.locale, country: ctx.country },
    ctx,
    "list price",
  );
  const product = data?.Catalog?.catalogOffer;
  if (!product) return null;

  // The page mapping can in principle point at a different edition. Only
  // trust the price when both titles are known and are the same game.
  const productTitle = stringOrNull(product.title);
  const offerTitle = stringOrNull(expectedTitle);
  if (!productTitle || !offerTitle || normalizeTitle(productTitle) !== normalizeTitle(offerTitle)) {
    ctx.logger.warn(
      `[epic-details] list price skipped: mapped product "${productTitle ?? "(unknown)"}" does not match "${offerTitle ?? "(unknown)"}"`,
    );
    return null;
  }

  const total = product.price?.totalPrice;
  const originalPrice = total?.originalPrice;
  if (typeof originalPrice !== "number" || !Number.isFinite(originalPrice) || originalPrice <= 0) {
    return null;
  }
  return { originalPrice, currencyCode: stringOrNull(total?.currencyCode) };
}

/**
 * Run one GraphQL query. Returns the `data` object, or null when Epic
 * answered with GraphQL errors (e.g. "Product can't be found") — those are
 * expected for products without ratings. Transport failures and unparseable
 * responses throw a layer-tagged error for `attempt` to absorb.
 */
async function graphql(query, variables, { endpoint, fetchImpl, logger }, label) {
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    logger.error(`[epic-details] ${label} request failed: ${err?.message ?? err}`);
    throw new EpicFetchError(
      `Epic details request failed: ${err?.message ?? err}`,
      { cause: err },
    );
  }

  let json;
  try {
    json = await response.json();
  } catch (err) {
    const body = await safeReadText(response);
    logger.error(
      `[epic-details] ${label} HTTP ${response.status} ${response.statusText ?? ""}: ${body.slice(0, 300)}`,
    );
    throw new EpicResponseError(
      `Failed to parse Epic details response (HTTP ${response.status})`,
      { cause: err },
    );
  }

  const errors = Array.isArray(json?.errors) ? json.errors : [];
  if (errors.length > 0) {
    const message = errors.map((e) => e?.message ?? "unknown").join("; ");
    logger.warn(`[epic-details] ${label} unavailable: ${message.slice(0, 300)}`);
    return null;
  }

  if (!response.ok) {
    logger.error(`[epic-details] ${label} HTTP ${response.status} ${response.statusText ?? ""}`);
    throw new EpicResponseError(`Epic details returned HTTP ${response.status}`);
  }

  return json?.data ?? null;
}

function normalizeTitle(value) {
  return String(value).trim().replace(/\s+/g, " ").toLowerCase();
}

function stringOrNull(v) {
  return typeof v === "string" && v.length > 0 ? v : null;
}

async function safeReadText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}
