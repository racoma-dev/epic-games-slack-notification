import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchOfferDetails } from "../scripts/providers/epic-details.js";

const silentLogger = { error: () => {}, warn: () => {}, info: () => {} };
const collectingLogger = () => {
  const lines = [];
  return { lines, error: (m) => lines.push(m), warn: (m) => lines.push(m), info: (m) => lines.push(m) };
};
const ENDPOINT = "https://example.invalid/graphql";

// A revealed vault giveaway: listed under the shared free-games namespace,
// which has neither a rating nor a list price.
const vaultOffer = {
  offerId: "vault-offer",
  productId: "free-games-ns",
  productSlug: "1000xresist-fd0537",
  title: "1000xRESIST",
  originalPrice: 0,
  discountPrice: 0,
  currencyCode: "JPY",
};

const NOTHING = { rating: null, originalPrice: null, currencyCode: null };

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return { ok, status, statusText: "", json: async () => body, text: async () => JSON.stringify(body) };
}

/**
 * Minimal GraphQL double: answers by operation name and records every call.
 * `handlers` maps operation name → body, a function of variables, or a
 * function that throws. An operation without a handler fails the request.
 */
function fakeGraphql(handlers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    assert.equal(url, ENDPOINT);
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Content-Type"], "application/json");
    assert.ok(init.signal, "every request must carry a timeout signal");
    const body = JSON.parse(init.body);
    const operation = body.query.match(/query (\w+)/)[1];
    calls.push({ operation, variables: body.variables });
    const handler = handlers[operation];
    if (!handler) throw new Error(`unexpected operation ${operation}`);
    return typeof handler === "function" ? handler(body.variables) : jsonResponse(handler);
  };
  return { fetchImpl, calls };
}

const MAPPING = {
  data: {
    StorePageMapping: {
      mapping: { sandboxId: "real-ns", mappings: { offerId: "real-offer" } },
    },
  },
};
const RATING = { data: { RatingsPolls: { getProductResult: { averageRating: 4.83 } } } };
const PRICE = {
  data: {
    Catalog: {
      catalogOffer: {
        title: "1000xRESIST",
        price: { totalPrice: { originalPrice: 1980, currencyCode: "JPY" } },
      },
    },
  },
};
const priceOf = (title, originalPrice, currencyCode = "JPY") => ({
  data: { Catalog: { catalogOffer: { title, price: { totalPrice: { originalPrice, currencyCode } } } } },
});

test("details: a vault giveaway gets its rating and list price from the product page", async () => {
  const { fetchImpl, calls } = fakeGraphql({
    getMappingByPageSlug: MAPPING,
    getProductResult: RATING,
    getCatalogOffer: PRICE,
  });
  const details = await fetchOfferDetails(vaultOffer, {
    endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
  });
  assert.deepEqual(details, { rating: 4.83, originalPrice: 1980, currencyCode: "JPY" });
  assert.deepEqual(calls.map((c) => c.operation), [
    "getMappingByPageSlug",
    "getProductResult",
    "getCatalogOffer",
  ]);
  // The shared free-games namespace must not be used for the product lookups.
  assert.deepEqual(calls[1].variables, { sandboxId: "real-ns", locale: "ja-JP" });
  assert.deepEqual(calls[2].variables, {
    sandboxId: "real-ns", offerId: "real-offer", locale: "ja-JP", country: "JP",
  });
});

test("details: an offer that already has a list price only gets a rating", async () => {
  const { fetchImpl, calls } = fakeGraphql({
    getMappingByPageSlug: MAPPING,
    getProductResult: RATING,
  });
  const details = await fetchOfferDetails(
    { ...vaultOffer, offerId: "own-offer", originalPrice: 2500 },
    { endpoint: ENDPOINT, fetchImpl, logger: silentLogger },
  );
  assert.deepEqual(details, { rating: 4.83, originalPrice: null, currencyCode: null });
  assert.deepEqual(calls.map((c) => c.operation), ["getMappingByPageSlug", "getProductResult"]);
});

test("details: without a page mapping the rating falls back to the offer namespace, the price is skipped", async () => {
  const { fetchImpl, calls } = fakeGraphql({
    getMappingByPageSlug: { data: { StorePageMapping: { mapping: null } } },
    getProductResult: RATING,
  });
  const logger = collectingLogger();
  const details = await fetchOfferDetails(vaultOffer, {
    endpoint: ENDPOINT, fetchImpl, logger,
  });
  // The giveaway slot's own ids are never used for a price lookup.
  assert.deepEqual(details, { rating: 4.83, originalPrice: null, currencyCode: null });
  assert.deepEqual(calls.map((c) => c.operation), ["getMappingByPageSlug", "getProductResult"]);
  assert.equal(calls[1].variables.sandboxId, "free-games-ns");
  assert.match(logger.lines.join("\n"), /list price skipped/);
});

test("details: an offer without a product page uses its own namespace for the rating", async () => {
  const { fetchImpl, calls } = fakeGraphql({ getProductResult: RATING });
  const details = await fetchOfferDetails(
    { ...vaultOffer, productSlug: null },
    { endpoint: ENDPOINT, fetchImpl, logger: silentLogger },
  );
  assert.deepEqual(details, { rating: 4.83, originalPrice: null, currencyCode: null });
  assert.deepEqual(calls.map((c) => c.operation), ["getProductResult"]);
});

test("details: a mapping without an offer id is not used for a price lookup", async () => {
  const { fetchImpl, calls } = fakeGraphql({
    getMappingByPageSlug: {
      data: { StorePageMapping: { mapping: { sandboxId: "real-ns", mappings: null } } },
    },
    getProductResult: RATING,
  });
  const details = await fetchOfferDetails(vaultOffer, {
    endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
  });
  assert.deepEqual(details, { rating: 4.83, originalPrice: null, currencyCode: null });
  assert.deepEqual(calls.map((c) => c.operation), ["getMappingByPageSlug", "getProductResult"]);
});

test("details: GraphQL errors mean 'not available' and do not throw", async () => {
  const notFound = {
    errors: [{ message: "RatingsPollsQuery/getProductResult: Request failed with status code 404" }],
    data: { RatingsPolls: { getProductResult: null } },
  };
  const { fetchImpl } = fakeGraphql({
    getMappingByPageSlug: MAPPING,
    getProductResult: notFound,
    getCatalogOffer: { errors: [{ message: "CatalogOffer/price: boom" }], data: null },
  });
  const details = await fetchOfferDetails(vaultOffer, {
    endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
  });
  assert.deepEqual(details, NOTHING);
});

test("details: a missing, zero or out-of-range rating is ignored", async () => {
  for (const averageRating of [null, 0, -1, 5.5, "4.5", Number.NaN]) {
    const { fetchImpl } = fakeGraphql({
      getMappingByPageSlug: MAPPING,
      getProductResult: { data: { RatingsPolls: { getProductResult: { averageRating } } } },
      getCatalogOffer: PRICE,
    });
    const details = await fetchOfferDetails(vaultOffer, {
      endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
    });
    assert.equal(details.rating, null, String(averageRating));
    assert.equal(details.originalPrice, 1980);
  }
});

test("details: a missing or non-positive list price is ignored", async () => {
  for (const originalPrice of [0, -100, null, "1980"]) {
    const { fetchImpl } = fakeGraphql({
      getMappingByPageSlug: MAPPING,
      getProductResult: RATING,
      getCatalogOffer: priceOf("1000xRESIST", originalPrice),
    });
    const details = await fetchOfferDetails(vaultOffer, {
      endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
    });
    assert.equal(details.rating, 4.83);
    assert.equal(details.originalPrice, null, String(originalPrice));
  }
});

test("details: a list price is only used when both titles are known and match", async () => {
  const cases = [
    ["1000xRESIST: Supporter Pack", "1000xRESIST"],
    ["1000xRESIST", ""],
    ["", "1000xRESIST"],
    [null, "1000xRESIST"],
  ];
  for (const [productTitle, offerTitle] of cases) {
    const { fetchImpl } = fakeGraphql({
      getMappingByPageSlug: MAPPING,
      getProductResult: RATING,
      getCatalogOffer: priceOf(productTitle, 4980),
    });
    const logger = collectingLogger();
    const details = await fetchOfferDetails(
      { ...vaultOffer, title: offerTitle },
      { endpoint: ENDPOINT, fetchImpl, logger },
    );
    assert.equal(details.rating, 4.83);
    assert.equal(details.originalPrice, null, `${productTitle} / ${offerTitle}`);
    assert.match(logger.lines.join("\n"), /does not match/);
  }
});

test("details: a title that differs only in case or spacing still matches", async () => {
  const { fetchImpl } = fakeGraphql({
    getMappingByPageSlug: MAPPING,
    getProductResult: RATING,
    getCatalogOffer: priceOf("  1000xresist  ", 1980),
  });
  const details = await fetchOfferDetails(vaultOffer, {
    endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
  });
  assert.equal(details.originalPrice, 1980);
});

test("details: a list price without a currency falls back to the offer currency", async () => {
  const { fetchImpl } = fakeGraphql({
    getMappingByPageSlug: MAPPING,
    getProductResult: RATING,
    getCatalogOffer: priceOf("1000xRESIST", 1980, null),
  });
  const details = await fetchOfferDetails(vaultOffer, {
    endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
  });
  assert.deepEqual(details, { rating: 4.83, originalPrice: 1980, currencyCode: "JPY" });
});

test("details: a failed price lookup keeps the rating and does not throw", async () => {
  const { fetchImpl } = fakeGraphql({
    getMappingByPageSlug: MAPPING,
    getProductResult: RATING,
    getCatalogOffer: () => { throw new Error("ECONNRESET"); },
  });
  const logger = collectingLogger();
  const details = await fetchOfferDetails(vaultOffer, { endpoint: ENDPOINT, fetchImpl, logger });
  assert.deepEqual(details, { rating: 4.83, originalPrice: null, currencyCode: null });
  assert.match(logger.lines.join("\n"), /list price lookup failed: Epic details request failed: ECONNRESET/);
});

test("details: once the endpoint itself fails the remaining lookups are skipped", async () => {
  for (const failure of [
    () => { throw new Error("ENOTFOUND"); },
    () => ({
      ok: false, status: 502, statusText: "Bad Gateway",
      json: async () => { throw new Error("invalid json"); },
      text: async () => "<html>down</html>",
    }),
    () => jsonResponse({}, { ok: false, status: 503 }),
  ]) {
    const { fetchImpl, calls } = fakeGraphql({ getMappingByPageSlug: failure });
    const details = await fetchOfferDetails(vaultOffer, {
      endpoint: ENDPOINT, fetchImpl, logger: silentLogger,
    });
    assert.deepEqual(details, NOTHING);
    assert.deepEqual(calls.map((c) => c.operation), ["getMappingByPageSlug"]);
  }
});
