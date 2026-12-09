import test from "node:test";
import assert from "node:assert/strict";
import { onRequest, kvStore } from "../functions/api/scan.js";

const IMG = Buffer.from("fake").toString("base64");
const kvMock = () => { const m = new Map(), puts = []; return { m, puts, get: async (k) => m.get(k) ?? null, put: async (k, v, o) => { puts.push(o); m.set(k, v); } }; };
const post = (b) => new Request("http://x/api/scan", { method: "POST", body: JSON.stringify(b) });
const good = { token: "tok1", mediaType: "image/jpeg", image: IMG };
const modelOk = async () => ({ ok: true, json: async () => ({ content: [{ type: "text", text: JSON.stringify({ scene: "ورشة", hazards: [{ term_en: "Guardrails", severity: "high", confidence: "high", what_seen: "x", question_ar: "y" }], not_assessable: "" }) }] }) });

async function withFetch(fn, body) { const old = globalThis.fetch; globalThis.fetch = fn; try { return await body(); } finally { globalThis.fetch = old; } }

test("Cloudflare: طلب صحيح يمرّ ويُحسب في KV بمدة انتهاء", async () => {
  const kv = kvMock();
  const env = { ACCESS_TOKENS: "tok1", ANTHROPIC_API_KEY: "k", DAILY_LIMIT: "2", QUOTA: kv };
  const r = await withFetch(modelOk, () => onRequest({ request: post(good), env }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).hazards[0].term_en, "Guardrails");
  assert.equal([...kv.m.values()][0], "1");
  assert.equal(kv.puts[0].expirationTtl, 172800);
});
test("Cloudflare: الحد اليومي يُطبَّق (429)", async () => {
  const kv = kvMock();
  const env = { ACCESS_TOKENS: "tok1", ANTHROPIC_API_KEY: "k", DAILY_LIMIT: "1", QUOTA: kv };
  await withFetch(modelOk, async () => {
    assert.equal((await onRequest({ request: post(good), env })).status, 200);
    assert.equal((await onRequest({ request: post(good), env })).status, 429);
  });
});
test("Cloudflare: دون ربط KV يُرفض الطلب (503) ولا يمرّ بلا حد", async () => {
  const env = { ACCESS_TOKENS: "tok1", ANTHROPIC_API_KEY: "k" };
  let called = false;
  const r = await withFetch(async () => { called = true; return modelOk(); }, () => onRequest({ request: post(good), env }));
  assert.equal(r.status, 503); assert.equal(called, false);
});
test("Cloudflare: رمز خاطئ 401، وطريقة غير POST 405", async () => {
  const env = { ACCESS_TOKENS: "tok1", ANTHROPIC_API_KEY: "k", QUOTA: kvMock() };
  assert.equal((await onRequest({ request: post({ ...good, token: "no" }), env })).status, 401);
  assert.equal((await onRequest({ request: new Request("http://x/api/scan"), env })).status, 405);
});
test("kvStore يمرّر القيمة نصًا", async () => {
  const kv = kvMock(); await kvStore(kv).set("a", 5); assert.equal(kv.m.get("a"), "5");
});
