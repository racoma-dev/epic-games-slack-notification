import { test } from "node:test";
import assert from "node:assert/strict";
import { enrichOffers, mergeDetails } from "../scripts/lib/enrich.js";

const silentLogger = { error: () => {}, warn: () => {}, info: () => {} };

const offer = {
  offerId: "A",
  productId: "NS-A",
  title: "Example Game",
  startDate: "2026-04-30T15:00:00Z",
  endDate: "2026-05-02T15:00:00Z",
  originalPrice: 0,
  discountPrice: 0,
  currencyCode: "JPY",
  url: "https://store.epicgames.com/ja-JP/p/example-game",
  offerType: "OTHERS",
};

// -------------------- mergeDetails --------------------

test("mergeDetails: fills in only the details that were found", () => {
  const merged = mergeDetails(offer, { rating: 4.83, originalPrice: 1980, currencyCode: "JPY" });
  assert.deepEqual(merged, { ...offer, rating: 4.83, originalPrice: 1980, currencyCode: "JPY" });
  assert.deepEqual(mergeDetails(offer, { rating: 4.83, originalPrice: null, currencyCode: null }), {
    ...offer, rating: 4.83,
  });
});

test("mergeDetails: a null detail never overwrites the offer's own price", () => {
  const paid = { ...offer, originalPrice: 2500 };
  const merged = mergeDetails(paid, { rating: null, originalPrice: null, currencyCode: null });
  assert.equal(merged, paid);
  assert.equal(mergeDetails(paid, { rating: 4.2, originalPrice: null, currencyCode: null }).originalPrice, 2500);
  assert.equal(mergeDetails(paid, null), paid);
  assert.equal(mergeDetails(paid, undefined), paid);
});

test("mergeDetails: keeps the offer currency when the detail has none", () => {
  const merged = mergeDetails(offer, { rating: null, originalPrice: 1980, currencyCode: null });
  assert.equal(merged.currencyCode, "JPY");
});

test("mergeDetails: does not mutate the input and keeps the dedupe key fields", () => {
  const merged = mergeDetails(offer, { rating: 4.83, originalPrice: 1980, currencyCode: "JPY" });
  assert.notEqual(merged, offer);
  assert.deepEqual(
    [merged.offerId, merged.startDate, merged.endDate],
    [offer.offerId, offer.startDate, offer.endDate],
  );
  assert.equal(offer.rating, undefined);
  assert.equal(offer.originalPrice, 0);
});

// -------------------- enrichOffers --------------------

test("enrichOffers: looks every offer up in order and passes locale/country through", async () => {
  const seen = [];
  const fetchDetails = async (o, opts) => {
    seen.push([o.offerId, opts.locale, opts.country]);
    return { rating: 4, originalPrice: null, currencyCode: null };
  };
  const out = await enrichOffers([{ ...offer, offerId: "A" }, { ...offer, offerId: "B" }], {
    locale: "en-US", country: "US", fetchDetails, logger: silentLogger,
  });
  assert.deepEqual(seen, [["A", "en-US", "US"], ["B", "en-US", "US"]]);
  assert.deepEqual(out.map((o) => [o.offerId, o.rating]), [["A", 4], ["B", 4]]);
});

test("enrichOffers: a throwing lookup sends the offer unchanged", async () => {
  const warned = [];
  const fetchDetails = async () => { throw new Error("boom"); };
  const out = await enrichOffers([offer], {
    fetchDetails, logger: { ...silentLogger, warn: (m) => warned.push(m) },
  });
  assert.deepEqual(out, [offer]);
  assert.match(warned.join("\n"), /details lookup failed for "Example Game": boom/);
});

test("enrichOffers: stops looking up once the time budget is exhausted", async () => {
  let clock = 1_000;
  const calls = [];
  const fetchDetails = async (o) => {
    calls.push(o.offerId);
    clock += 20_000;
    return { rating: 4, originalPrice: null, currencyCode: null };
  };
  const warned = [];
  const c = { ...offer, offerId: "C" };
  const out = await enrichOffers([{ ...offer, offerId: "A" }, { ...offer, offerId: "B" }, c], {
    fetchDetails, budgetMs: 30_000, now: () => clock,
    logger: { ...silentLogger, warn: (m) => warned.push(m) },
  });
  // A is looked up (clock 1,000 → 21,000), B starts at 21,000 (< 31,000) and
  // pushes the clock to 41,000, so C is skipped.
  assert.deepEqual(calls, ["A", "B"]);
  assert.deepEqual(out.map((o) => o.rating), [4, 4, undefined]);
  assert.equal(out[2], c);
  assert.match(warned.join("\n"), /time budget exhausted/);
});

test("enrichOffers: logs how many offers got details and handles empty input", async () => {
  const logged = [];
  const logger = { ...silentLogger, info: (m) => logged.push(m) };
  await enrichOffers([offer, { ...offer, offerId: "B" }], {
    fetchDetails: async (o) =>
      o.offerId === "A"
        ? { rating: null, originalPrice: null, currencyCode: null }
        : { rating: 4.5, originalPrice: null, currencyCode: null },
    logger,
  });
  assert.deepEqual(logged, ["[enrich] details=1/2"]);
  assert.deepEqual(await enrichOffers([], { logger }), []);
  assert.deepEqual(await enrichOffers(undefined, { logger }), []);
});
