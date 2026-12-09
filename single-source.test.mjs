import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHandler as viaNetlify } from "../netlify/functions/scan.mjs";
import { createHandler as viaLib } from "../lib/scan.mjs";
import { SYSTEM } from "../lib/prompt.mjs";
import * as nlPrompt from "../netlify/functions/prompt.mjs";

const model = (hz) => async () =>
  new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ scene: "م", hazards: hz, not_assessable: "" }) }] }), { status: 200 });
const store = () => { const m = new Map(); return async () => ({ get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v) }); };
const req = () => new Request("http://x/api/scan", { method: "POST", body: JSON.stringify({ token: "t", mediaType: "image/jpeg", image: "QQ==" }) });
const hz = [{ term_en: "Fall Protection", severity: "critical", confidence: "high", what_seen: "أ", question_ar: "ب" }];

for (const [name, make] of [["netlify", viaNetlify], ["cloudflare/lib", viaLib]]) {
  test(`${name}: الخطر «critical» لا يُخفَّض إلى medium`, async () => {
    const h = make({ env: { ACCESS_TOKENS: "t", ANTHROPIC_API_KEY: "k" }, fetchFn: model(hz), getStore: store() });
    const r = await h(req());
    assert.equal(r.status, 200);
    assert.equal((await r.json()).hazards[0].severity, "critical");
  });
}

test("مصدر واحد: التعليمات تذكر critical، وملف Netlify يعيد تصدير lib فقط", () => {
  assert.match(SYSTEM, /critical\|high\|medium\|low/);
  assert.equal(nlPrompt.SYSTEM, SYSTEM);
  assert.match(readFileSync(new URL("../netlify/functions/scan.mjs", import.meta.url), "utf8"), /lib\/scan\.mjs/);
});

test("لا نسخ مكررة قديمة لـscan/prompt خارج lib", () => {
  for (const p of ["../scan.mjs", "../prompt.mjs", "../report.mjs", "../../scan.mjs", "../../prompt.mjs"]) {
    assert.equal(existsSync(new URL(p, import.meta.url)), false, p);
  }
});

test("ترويسات الأمان موجودة وتحجب التضمين", () => {
  const h = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  assert.match(h, /Content-Security-Policy:.*frame-ancestors 'none'/);
  assert.match(h, /X-Content-Type-Options: nosniff/);
});
