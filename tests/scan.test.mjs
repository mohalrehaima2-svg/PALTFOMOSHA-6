import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../netlify/functions/scan.mjs";

const IMG = Buffer.from("fake").toString("base64");
const memStore = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, m }; };
const modelOk = (hazards = [{ term_en: "Guardrails", severity: "high", confidence: "high", what_seen: "x", question_ar: "y" }]) =>
  async () => ({ ok: true, json: async () => ({ content: [{ type: "text", text: JSON.stringify({ scene: "ورشة", hazards, not_assessable: "" }) }] }) });
const req = (b, method = "POST") => new Request("http://x/api/scan", { method, body: method === "POST" ? JSON.stringify(b) : undefined });
const mk = (over = {}, store = memStore()) => ({
  store,
  h: createHandler({ env: { ACCESS_TOKENS: "tok1,tok2", DAILY_LIMIT: "2", ANTHROPIC_API_KEY: "k", ...(over.env || {}) },
    fetchFn: over.fetchFn || modelOk(), getStore: over.getStore || (async () => store) }),
});
const good = { token: "tok1", mediaType: "image/jpeg", image: IMG };

test("method other than POST is rejected", async () => { assert.equal((await mk().h(req(null, "GET"))).status, 405); });
test("wrong or missing token -> 401", async () => {
  const { h } = mk();
  assert.equal((await h(req({ ...good, token: "nope" }))).status, 401);
  assert.equal((await h(req({ ...good, token: undefined }))).status, 401);
});
test("no tokens configured -> 401", async () => { assert.equal((await mk({ env: { ACCESS_TOKENS: "" } }).h(req(good))).status, 401); });
test("bad image type / empty / oversize -> 400", async () => {
  const { h } = mk();
  assert.equal((await h(req({ ...good, mediaType: "image/gif" }))).status, 400);
  assert.equal((await h(req({ ...good, image: "" }))).status, 400);
  assert.equal((await h(req({ ...good, image: "a".repeat(6_000_001) }))).status, 400);
});
test("success returns cleaned hazards and counts quota", async () => {
  const { h, store } = mk();
  const r = await h(req(good)); assert.equal(r.status, 200);
  const j = await r.json(); assert.equal(j.hazards[0].term_en, "Guardrails");
  assert.equal([...store.m.values()][0], "1");
});
test("daily limit enforced -> 429", async () => {
  const { h } = mk();
  assert.equal((await h(req(good))).status, 200);
  assert.equal((await h(req(good))).status, 200);
  assert.equal((await h(req(good))).status, 429);
});
test("quota is per token", async () => {
  const { h } = mk();
  await h(req(good)); await h(req(good));
  assert.equal((await h(req({ ...good, token: "tok2" }))).status, 200);
});
test("quota store unavailable -> fail closed 503 (v18 failed open)", async () => {
  const { h } = mk({ getStore: async () => { throw new Error("down"); } });
  assert.equal((await h(req(good))).status, 503);
});
test("quota store unavailable + QUOTA_FAIL_OPEN=true -> proceeds", async () => {
  const { h } = mk({ env: { QUOTA_FAIL_OPEN: "true" }, getStore: async () => { throw new Error("down"); } });
  assert.equal((await h(req(good))).status, 200);
});
test("upstream error -> 502 and quota refunded", async () => {
  const { h, store } = mk({ fetchFn: async () => ({ ok: false }) });
  assert.equal((await h(req(good))).status, 502);
  assert.equal([...store.m.values()][0], "0");
});
test("network failure -> 502 and quota refunded", async () => {
  const { h, store } = mk({ fetchFn: async () => { throw new Error("net"); } });
  assert.equal((await h(req(good))).status, 502);
  assert.equal([...store.m.values()][0], "0");
});
test("unparseable model output -> 502 and refunded", async () => {
  const { h, store } = mk({ fetchFn: async () => ({ ok: true, json: async () => ({ content: [{ type: "text", text: "no json" }] }) }) });
  assert.equal((await h(req(good))).status, 502);
  assert.equal([...store.m.values()][0], "0");
});
test("model output is sanitised: max 8 hazards, bad enums normalised, empty terms dropped", async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ term_en: "T" + i, severity: "weird", confidence: "??" }));
  many.push({ term_en: "" });
  const j = await (await mk({ fetchFn: modelOk(many) }).h(req(good))).json();
  assert.equal(j.hazards.length, 8);
  assert.equal(j.hazards[0].severity, "medium");
  assert.equal(j.hazards[0].confidence, "medium");
});
test("API key is sent server-side only and image is not stored", async () => {
  let seen;
  const { h, store } = mk({ fetchFn: async (u, o) => { seen = o; return modelOk()(); } });
  await h(req(good));
  assert.equal(seen.headers["x-api-key"], "k");
  assert.ok(![...store.m.values()].some((v) => String(v).includes(IMG)));
});

test("SCAN_TIMEOUT_MS: a hanging model call is aborted -> 502 and quota refunded", async () => {
  const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const { h, store } = mk({ env: { SCAN_TIMEOUT_MS: "1000" }, fetchFn: hang });
  const t0 = Date.now();
  const r = await h(req(good));
  assert.equal(r.status, 502);
  assert.ok(Date.now() - t0 < 5000, "must abort near the configured timeout");
  assert.equal([...store.m.values()][0], "0");
});
