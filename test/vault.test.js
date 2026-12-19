import { test } from "node:test";
import assert from "node:assert/strict";
import { mapToOffers } from "../scripts/providers/epic.js";
import { filterCurrentFreeOffers } from "../scripts/lib/filter.js";
import { buildMessageText } from "../scripts/lib/notifier.js";
import { emptyState, recordNotified, selectNewOffers } from "../scripts/lib/state.js";

// Reduced from the Japanese freeGamesPromotions response on 2026-12-19.
const now = "2026-12-19T08:12:54Z";
const promotion = {
  startDate: "2026-12-18T16:00:00.000Z",
  endDate: "2026-12-19T16:00:00.000Z",
  discountSetting: { discountPercentage: 0 },
};
const game = {
  id: "7b086ec5e2da42aa95a0197c4bea79e2",
  title: "PlateUp!",
  offerType: "OTHERS",
  productSlug: "plateup-a99631",
  urlSlug: "holidaysale-mysterygame3-2026",
  categories: [{ path: "freegames/vaulted" }, { path: "games" }],
  price: { totalPrice: { originalPrice: 0, discountPrice: 0, currencyCode: "JPY" } },
  promotions: { promotionalOffers: [{ promotionalOffers: [promotion] }] },
};

function mapGames(...elements) {
  return mapToOffers({ data: { Catalog: { searchStore: { elements } } } });
}

test("vault: a revealed giveaway is sent once with the product link and no false list price", () => {
  const teaser = {
    ...game,
    id: "next",
    title: "Mystery Game 4 - Holiday Sale 2026",
    productSlug: "[]",
    promotions: {
      promotionalOffers: [],
      upcomingPromotionalOffers: [{ promotionalOffers: [{
        ...promotion,
        startDate: promotion.endDate,
        endDate: "2026-12-20T16:00:00.000Z",
      }] }],
    },
  };
  const offers = mapGames(game, teaser);
  const active = filterCurrentFreeOffers(offers, { now });
  assert.deepEqual(active.map((o) => o.title), ["PlateUp!"]);
  const text = buildMessageText(active[0], { now });
  assert.ok(text.includes("https://store.epicgames.com/ja-JP/p/plateup-a99631"));
  assert.match(text, /期限: 2026\/12\/20 01:00 JST/);
  assert.doesNotMatch(text, /通常価格/);
  const state = recordNotified(emptyState(), active, { now });
  assert.deepEqual(selectNewOffers(active, state), []);
  assert.deepEqual(filterCurrentFreeOffers(offers, { now: promotion.endDate }), []);
});

test("vault: a productHome mapping and a positive list price also qualify", () => {
  const offers = mapGames({
    ...game,
    productSlug: null,
    catalogNs: { mappings: [{ pageType: "productHome", pageSlug: game.productSlug }] },
    price: { totalPrice: { ...game.price.totalPrice, originalPrice: 1980 } },
  });
  const active = filterCurrentFreeOffers(offers, { now });
  assert.equal(active.length, 1);
  assert.match(buildMessageText(active[0], { now }), /通常価格: .*1,980/);
});

test("vault: an active window alone cannot reveal a teaser or qualify unrelated offers", () => {
  const [offer] = mapGames(game);
  for (const change of [
    { productSlug: "[]" }, { productSlug: null }, { productSlug: "free-games" },
    { title: "Mystery Game 4 - Holiday Sale 2026" }, { title: "" },
    { categoryPaths: ["games"] }, { categoryPaths: ["freegames/vaulted"] },
    { offerType: "ADD_ON" }, { discountPrice: 500 }, { discountPrice: null },
    { discountPercentage: 50 }, { discountPercentage: null }, { originalPrice: null },
  ]) {
    const active = filterCurrentFreeOffers([{ ...offer, ...change }], { now });
    assert.deepEqual(active, [], JSON.stringify(change));
  }
});
