import { test } from "node:test";
import assert from "node:assert/strict";
import {
  notifyOffer,
  notifyOffers,
  buildMessageText,
  buildMessageBlocks,
  formatJst,
  formatRating,
  formatRemaining,
  formatPrice,
} from "../scripts/lib/notifier.js";

const NOW = new Date("2026-05-01T03:00:00Z"); // JST 12:00
const SECRET_WEBHOOK = "https://hooks.slack.com/services/SUPER/SECRET/TOKEN12345";

const sampleOffer = {
  offerId: "A",
  productId: "NS-A",
  title: "Example Game",
  startDate: "2026-04-30T15:00:00Z", // JST 2026-05-01 00:00
  endDate: "2026-05-02T15:00:00Z",   // JST 2026-05-03 00:00
  originalPrice: 2000,
  discountPrice: 0,
  currencyCode: "JPY",
  discountPercentage: 0,
  url: "https://store.epicgames.com/ja-JP/p/example-game",
  offerType: "BASE_GAME",
};

const silentLogger = { error: () => {}, warn: () => {}, info: () => {} };

// -------------------- formatJst --------------------

test("formatJst: renders Asia/Tokyo with YYYY/MM/DD HH:MM JST", () => {
  // 2026-05-03T15:00:00Z == JST 2026-05-04 00:00
  assert.equal(formatJst("2026-05-03T15:00:00Z"), "2026/05/04 00:00 JST");
});

test("formatJst: returns the input as-is when not parseable", () => {
  assert.equal(formatJst("garbage"), "garbage");
});

// -------------------- formatRemaining --------------------

test("formatRemaining: days + hours", () => {
  // end 2026-05-03T06:00Z, now 2026-05-01T03:00Z → 2d 3h
  assert.equal(formatRemaining("2026-05-03T06:00:00Z", NOW), "残り 2日3時間");
});

test("formatRemaining: minutes only when no days/hours", () => {
  assert.equal(formatRemaining("2026-05-01T03:45:00Z", NOW), "残り 45分");
});

test("formatRemaining: <1 minute fallback", () => {
  assert.equal(formatRemaining("2026-05-01T03:00:30Z", NOW), "残り 1分未満");
});

test("formatRemaining: returns null for past dates", () => {
  assert.equal(formatRemaining("2026-04-30T00:00:00Z", NOW), null);
});

// -------------------- formatPrice --------------------

test("formatPrice: JPY (zero-decimal) treats input as major units", () => {
  // ja-JP locale uses the full-width yen sign ￥ — Slack renders identically.
  assert.match(formatPrice(1080, "JPY"), /1,080/);
});

test("formatPrice: USD treats input as cents", () => {
  assert.equal(formatPrice(1080, "USD"), "$10.80");
});

test("formatPrice: returns null on non-numeric or missing currency", () => {
  assert.equal(formatPrice(null, "JPY"), null);
  assert.equal(formatPrice(1080, null), null);
});

// -------------------- formatRating --------------------

test("formatRating: always shows two decimals", () => {
  assert.equal(formatRating(4.83), "4.83");
  assert.equal(formatRating(4.9), "4.90");
  assert.equal(formatRating(4), "4.00");
  assert.equal(formatRating(4.567), "4.57");
  assert.equal(formatRating(5), "5.00");
});

test("formatRating: returns null for missing or out-of-range values", () => {
  assert.equal(formatRating(null), null);
  assert.equal(formatRating(undefined), null);
  assert.equal(formatRating("4.5"), null);
  assert.equal(formatRating(0), null);
  assert.equal(formatRating(-1), null);
  assert.equal(formatRating(5.1), null);
  assert.equal(formatRating(Number.NaN), null);
});

// -------------------- buildMessageText --------------------

test("buildMessageText: includes all required + recommended fields", () => {
  const text = buildMessageText(sampleOffer, { now: NOW });
  // Required (FR-5)
  assert.match(text, /タイトル: Example Game/);
  assert.match(text, /URL: https:\/\/store\.epicgames\.com\/ja-JP\/p\/example-game/);
  assert.match(text, /期限: 2026\/05\/03 00:00 JST/);
  // Recommended
  assert.match(text, /開始: 2026\/05\/01 00:00 JST/);
  assert.match(text, /検知日時: 2026\/05\/01 12:00 JST/);
  assert.match(text, /残り /);
  // Optional (price + type)
  assert.match(text, /通常価格: /);
  assert.match(text, /種別: 本体/);
});

test("buildMessageText: shows the Epic player rating when it is known", () => {
  assert.match(buildMessageText({ ...sampleOffer, rating: 4.83 }, { now: NOW }), /レビュー: ★4\.83 \/ 5/);
  assert.doesNotMatch(buildMessageText(sampleOffer, { now: NOW }), /レビュー/);
});

test("buildMessageText: starts with the spec emoji header", () => {
  assert.ok(buildMessageText(sampleOffer, { now: NOW }).startsWith("🎮 Epic無料配布を検知"));
});

test("buildMessageText: gracefully handles offers missing optional fields", () => {
  const minimal = {
    offerId: "M",
    title: "Minimal",
    endDate: "2026-05-02T15:00:00Z",
    url: "https://store.epicgames.com/ja-JP/p/minimal",
  };
  const text = buildMessageText(minimal, { now: NOW });
  assert.match(text, /タイトル: Minimal/);
  assert.match(text, /期限: /);
  assert.doesNotMatch(text, /通常価格: /);
  assert.doesNotMatch(text, /種別: /);
});

test("buildMessageText: maps offerType to Japanese label", () => {
  assert.match(buildMessageText({ ...sampleOffer, offerType: "ADD_ON" }, { now: NOW }), /種別: DLC/);
  assert.match(buildMessageText({ ...sampleOffer, offerType: "BUNDLE" }, { now: NOW }), /種別: バンドル/);
});

// -------------------- buildMessageBlocks --------------------

test("buildMessageBlocks: title image first, then the message text", () => {
  const offer = { ...sampleOffer, rating: 4.83, imageUrl: "https://cdn1.epicgames.com/spt-assets/game-wide.jpg" };
  const blocks = buildMessageBlocks(offer, { now: NOW });
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], {
    type: "image",
    image_url: "https://cdn1.epicgames.com/spt-assets/game-wide.jpg",
    alt_text: "Example Game",
  });
  assert.equal(blocks[1].type, "section");
  assert.equal(blocks[1].text.type, "mrkdwn");
  assert.match(blocks[1].text.text, /タイトル: Example Game/);
  assert.match(blocks[1].text.text, /レビュー: ★4\.83 \/ 5/);
});

test("buildMessageBlocks: omits the image block without a usable https image", () => {
  for (const imageUrl of [undefined, null, "", "http://insecure.example/x.jpg", "javascript:alert(1)"]) {
    const blocks = buildMessageBlocks({ ...sampleOffer, imageUrl }, { now: NOW });
    assert.equal(blocks.length, 1, String(imageUrl));
    assert.equal(blocks[0].type, "section");
  }
});

test("buildMessageBlocks: escapes mrkdwn control characters in the text", () => {
  const blocks = buildMessageBlocks({ ...sampleOffer, title: "Bread & Fred <Remastered>" }, { now: NOW });
  assert.match(blocks[0].text.text, /Bread &amp; Fred &lt;Remastered&gt;/);
});

test("buildMessageBlocks: falls back to a generic alt text for an untitled offer", () => {
  const blocks = buildMessageBlocks({ imageUrl: "https://cdn1.epicgames.com/x.jpg" }, { now: NOW });
  assert.equal(blocks[0].alt_text, "Epic Games Store");
});

// -------------------- notifyOffer --------------------

test("notifyOffer: returns ok:false when webhook URL is missing", async () => {
  const r = await notifyOffer(sampleOffer, { fetchImpl: () => { throw new Error("must not run"); }, now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.error.message, /SLACK_WEBHOOK_URL/);
});

test("notifyOffer: posts JSON with text payload to the webhook URL", async () => {
  const captured = [];
  const fakeFetch = async (url, init) => {
    captured.push({ url, init });
    return { ok: true, status: 200, text: async () => "" };
  };
  const r = await notifyOffer(sampleOffer, { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, SECRET_WEBHOOK);
  assert.equal(captured[0].init.method, "POST");
  assert.equal(captured[0].init.headers["Content-Type"], "application/json");
  const body = JSON.parse(captured[0].init.body);
  assert.equal(typeof body.text, "string");
  assert.match(body.text, /Example Game/);
  assert.ok(Array.isArray(body.blocks));
  assert.equal(body.blocks.at(-1).type, "section");
});

test("notifyOffer: sends the title image as an image block", async () => {
  let body;
  const fakeFetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return { ok: true, status: 200, text: async () => "" };
  };
  await notifyOffer(
    { ...sampleOffer, imageUrl: "https://cdn1.epicgames.com/spt-assets/game-wide.jpg" },
    { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW },
  );
  assert.equal(body.blocks[0].type, "image");
  assert.equal(body.blocks[0].image_url, "https://cdn1.epicgames.com/spt-assets/game-wide.jpg");
});

test("notifyOffer: payload does NOT contain the webhook URL (NFR-3)", async () => {
  let bodyStr = "";
  const fakeFetch = async (_url, init) => {
    bodyStr = init.body;
    return { ok: true, status: 200, text: async () => "" };
  };
  await notifyOffer(sampleOffer, { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW });
  assert.doesNotMatch(bodyStr, /SUPER|SECRET|TOKEN12345/);
});

test("notifyOffer: a rejected block payload falls back to plain text", async () => {
  const bodies = [];
  const fakeFetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1
      ? { ok: false, status: 400, statusText: "Bad Request", text: async () => "invalid_blocks" }
      : { ok: true, status: 200, text: async () => "" };
  };
  const r = await notifyOffer(
    { ...sampleOffer, imageUrl: "https://cdn1.epicgames.com/spt-assets/game-wide.jpg" },
    { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger: silentLogger },
  );
  assert.equal(r.ok, true);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].blocks);
  assert.equal(bodies[1].blocks, undefined);
  assert.match(bodies[1].text, /Example Game/);
});

test("notifyOffer: the 400 fallback log does not leak the webhook URL (NFR-3)", async () => {
  const logged = [];
  const logger = { error: (m) => logged.push(m), warn: (m) => logged.push(m), info: (m) => logged.push(m) };
  const fakeFetch = async () => ({
    ok: false, status: 400, statusText: "Bad Request",
    text: async () => `invalid_blocks for ${SECRET_WEBHOOK}`,
  });
  await notifyOffer(sampleOffer, { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger });
  assert.match(logged.join("\n"), /retrying as plain text/);
  assert.doesNotMatch(logged.join("\n"), /SUPER|SECRET|TOKEN12345/);
});

test("notifyOffer: does not retry when the plain-text retry also fails", async () => {
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    return { ok: false, status: 400, statusText: "Bad Request", text: async () => "invalid_payload" };
  };
  const r = await notifyOffer(sampleOffer, {
    webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger: silentLogger,
  });
  assert.equal(r.ok, false);
  assert.match(r.error.message, /HTTP 400/);
  assert.equal(calls, 2);
});

test("notifyOffer: HTTP error returns ok:false and does NOT throw", async () => {
  const fakeFetch = async () => ({ ok: false, status: 500, statusText: "ISE", text: async () => "down" });
  const r = await notifyOffer(sampleOffer, {
    webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger: silentLogger,
  });
  assert.equal(r.ok, false);
  assert.match(r.error.message, /HTTP 500/);
});

test("notifyOffer: network throw returns ok:false and does NOT throw", async () => {
  const fakeFetch = async () => { throw new Error("ECONNRESET"); };
  const r = await notifyOffer(sampleOffer, {
    webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger: silentLogger,
  });
  assert.equal(r.ok, false);
  assert.equal(r.error.message, "ECONNRESET");
});

test("notifyOffer: NFR-3 — webhook URL is never written to logs", async () => {
  const logged = [];
  const logger = { error: (m) => logged.push(m), warn: (m) => logged.push(m), info: (m) => logged.push(m) };
  const fakeFetch = async () => ({ ok: false, status: 500, statusText: "ISE", text: async () => "secret-body" });
  await notifyOffer(sampleOffer, { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger });
  assert.doesNotMatch(logged.join("\n"), /SUPER|SECRET|TOKEN12345/);
});

// -------------------- notifyOffers --------------------

test("notifyOffers: sends sequentially in input order", async () => {
  const order = [];
  const fakeFetch = async (_u, init) => {
    order.push(JSON.parse(init.body).text.match(/タイトル: (\S+)/)[1]);
    return { ok: true, status: 200, text: async () => "" };
  };
  await notifyOffers(
    [
      { ...sampleOffer, offerId: "A", title: "First" },
      { ...sampleOffer, offerId: "B", title: "Second" },
      { ...sampleOffer, offerId: "C", title: "Third" },
    ],
    { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW },
  );
  assert.deepEqual(order, ["First", "Second", "Third"]);
});

test("notifyOffers: continues after a failure and reports per-offer status", async () => {
  let n = 0;
  const fakeFetch = async () => {
    n++;
    return n === 2
      ? { ok: false, status: 429, statusText: "Too Many", text: async () => "rate" }
      : { ok: true, status: 200, text: async () => "" };
  };
  const out = await notifyOffers(
    [
      { ...sampleOffer, offerId: "A" },
      { ...sampleOffer, offerId: "B" },
      { ...sampleOffer, offerId: "C" },
    ],
    { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW, logger: silentLogger },
  );
  assert.deepEqual(
    out.map((r) => ({ id: r.offer.offerId, ok: r.ok })),
    [
      { id: "A", ok: true },
      { id: "B", ok: false },
      { id: "C", ok: true },
    ],
  );
});

test("notifyOffers: returns [] for empty / nullish input", async () => {
  const calls = [];
  const fakeFetch = async () => { calls.push(1); return { ok: true, status: 200, text: async () => "" }; };
  assert.deepEqual(await notifyOffers([], { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW }), []);
  assert.deepEqual(await notifyOffers(undefined, { webhookUrl: SECRET_WEBHOOK, fetchImpl: fakeFetch, now: NOW }), []);
  assert.equal(calls.length, 0);
});
