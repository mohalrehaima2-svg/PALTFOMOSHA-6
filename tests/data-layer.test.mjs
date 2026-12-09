import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// تحميل supabase-data.js كما يحمّله المتصفح، ثم استخدام المصنع مع عميل وهمي
const src = readFileSync(join(import.meta.dirname, "..", "public", "supabase-data.js"), "utf8");
const ctx = vm.createContext({ console }); vm.runInContext(src, ctx);
const Factory = ctx.OSHDataFactory;

const memStorage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
let n = 0;
function setup({ uid = "u1", online = true, profile = { user_id: "u1", institution_id: "inst1", role: "learner" } } = {}) {
  const storage = memStorage();
  const server = { rows: new Map(), calls: [], mode: "ok", failOnce: null };
  const state = { uid, online };
  const client = {
    from: (table) => ({
      upsert: async (payload, opts) => {
        server.calls.push({ table, payload, opts });
        if (server.mode === "network") return { error: { message: "TypeError: Failed to fetch", status: 0 } };
        if (server.mode === "auth") return { error: { message: "JWT expired", code: "PGRST301", status: 401 } };
        if (server.mode === "rls") return { error: { message: 'new row violates row-level security policy for table "x"', code: "42501" } };
        if (server.failOnce && server.failOnce(payload)) { server.failOnce = null; server.rows.set(table + ":" + (payload.id || payload.item_key), payload); return { error: { message: "Failed to fetch", status: 0 } }; }
        const key = table + ":" + (payload.id || payload.course_id + "|" + payload.item_key);
        if (opts && opts.ignoreDuplicates && server.rows.has(key)) return { error: null };
        server.rows.set(key, payload); return { error: null };
      },
    }),
    rpc: async (name) => ({ error: { message: "invalid_code" }, data: null }),
  };
  const env = { storage, client: () => client, getUserId: () => state.uid, isOnline: () => state.online, uuid: () => "id-" + ++n, now: () => 1700000000000 + n * 1000 };
  const api = Factory(env);
  if (profile) storage.setItem("osh_profile_cache_v1", JSON.stringify({ [uid]: profile }));
  return { api, server, state, storage, env };
}

test("متصل: التقدم يُرسل فورًا ويفرغ الطابور", async () => {
  const { api, server } = setup();
  const r = await api.saveProgress("c1", "m1", { done: 1 });
  assert.deepEqual([r.queued, r.synced], [true, true]);
  assert.equal(api.status().pending, 0);
  assert.equal(server.calls[0].payload.learner_user_id, "u1");
  assert.equal(server.calls[0].opts.onConflict, "course_id,learner_user_id,item_key");
});
test("دون إنترنت: يبقى في الطابور ثم يُرسل عند عودة الاتصال", async () => {
  const { api, server, state } = setup({ online: false });
  const r = await api.saveProgress("c1", "m1", { done: 1 });
  assert.deepEqual([r.queued, r.synced], [true, false]);
  assert.equal(server.calls.length, 0); assert.equal(api.status().pending, 1);
  state.online = true;
  const f = await api.flush();
  assert.equal(f.sent, 1); assert.equal(api.status().pending, 0); assert.equal(server.rows.size, 1);
});
test("الطابور يبقى بعد إعادة تحميل التطبيق (instance جديد على نفس التخزين)", async () => {
  const a = setup({ online: false });
  await a.api.saveProgress("c1", "m1", { done: 1 }); await a.api.saveResult({ name: "اختبار", score: 7, max: 10 });
  const api2 = Factory({ ...a.env, isOnline: () => true });
  assert.equal(api2.status().pending, 2);
  assert.equal((await api2.flush()).sent, 2);
});
test("حفظ التقدم لنفس العنصر مرتين دون إنترنت يُبقي الأحدث فقط", async () => {
  const { api, state, server } = setup({ online: false });
  await api.saveProgress("c1", "m1", { done: 1 }); await api.saveProgress("c1", "m1", { done: 5 }); await api.saveProgress("c1", "m2", { done: 2 });
  assert.equal(api.status().pending, 2);
  state.online = true; await api.flush();
  const sent = server.calls.filter((c) => c.payload.item_key === "m1");
  assert.equal(sent.length, 1); assert.equal(JSON.stringify(sent[0].payload.progress), JSON.stringify({ done: 5 }));
});
test("النتيجة لا تتكرر: انقطاع بعد قبول الخادم ثم إعادة المحاولة بنفس المعرّف", async () => {
  const { api, server, state } = setup();
  server.failOnce = (p) => p.assessment_name === "اختبار";   // الخادم يقبل ثم ينقطع الرد
  const r = await api.saveResult({ name: "اختبار", score: 8, max: 10 });
  assert.equal(r.synced, false);
  await api.flush();
  assert.equal(api.status().pending, 0);
  assert.equal([...server.rows.keys()].filter((k) => k.startsWith("assessment_results")).length, 1);
  void state;
});
test("رفض نهائي: يُدفن العنصر ويستمر الإرسال", async () => {
  const s = setup({ online: false });
  await s.api.saveProgress("c1", "bad", {}); await s.api.saveProgress("c1", "good", {});
  s.state.online = true; s.server.mode = "rls";
  const f = await s.api.flush();
  assert.equal(f.sent, 0); assert.equal(s.api.status().pending, 0); assert.equal(s.api.status().dead, 2);
  assert.equal(s.api.deadLetters()[0].item.key, "c1|bad");
});
test("خطأ شبكة أو انتهاء الجلسة: يتوقف ويحتفظ بالعناصر دون دفنها", async () => {
  for (const mode of ["network", "auth"]) {
    const s = setup({ online: false });
    await s.api.saveProgress("c1", "a", {}); await s.api.saveProgress("c1", "b", {});
    s.state.online = true; s.server.mode = mode;
    const f = await s.api.flush();
    assert.equal(f.reason, mode); assert.equal(f.left, 2); assert.equal(s.api.status().dead, 0);
    assert.equal(s.server.calls.length, 1, "توقف بعد أول فشل");
  }
});
test("لا تُرسل عناصر مستخدم آخر على نفس الجهاز", async () => {
  const s = setup({ online: false });
  await s.api.saveProgress("c1", "m1", {});
  s.state.uid = "u2"; s.state.online = true;
  const f = await s.api.flush();
  assert.equal(f.sent, 0); assert.equal(s.server.calls.length, 0);
  s.state.uid = "u1"; assert.equal(s.api.status().pending, 1);
});
test("بلا حساب أو بلا معهد أو درجة غير صالحة: لا يدخل شيء الطابور", async () => {
  const a = setup({ uid: null }); assert.equal((await a.api.saveProgress("c", "i", {})).error, "signed_out");
  const b = setup({ profile: { user_id: "u1", institution_id: null } }); assert.equal((await b.api.saveProgress("c", "i", {})).error, "no_institution");
  const c = setup();
  for (const [s, m] of [[11, 10], [-1, 10], [5, 0], ["x", 10]]) assert.equal((await c.api.saveResult({ name: "t", score: s, max: m })).error, "invalid_score");
  assert.equal(c.api.status().pending, 0);
});
test("استدعاءات flush المتزامنة تتشارك تشغيلًا واحدًا (لا إرسال مزدوج)", async () => {
  const s = setup({ online: false });
  await s.api.saveProgress("c1", "m1", {}); s.state.online = true;
  const [x, y] = await Promise.all([s.api.flush(), s.api.flush()]);
  assert.equal(s.server.calls.length, 1); assert.equal(x.sent + y.sent, 2); // نفس الوعد يُرجَع مرتين
});
test("رسائل الأخطاء بالعربية لرمز انضمام خاطئ", async () => {
  const s = setup();
  await assert.rejects(s.api.joinInstitution("zzz"), /رمز الانضمام غير صحيح/);
});
test("النتيجة ترسل معرّفًا ثابتًا ودرجة صحيحة وlearner_user_id من الجلسة لا من المُدخل", async () => {
  const s = setup();
  await s.api.saveResult({ name: "اختبار OSHA", score: 8, max: 10, courseId: null, details: { q: 10 }, learner_user_id: "evil" });
  const p = s.server.calls[0].payload;
  assert.equal(p.learner_user_id, "u1"); assert.equal(p.institution_id, "inst1"); assert.ok(p.id); assert.equal(s.server.calls[0].opts.ignoreDuplicates, true);
});

test("التقدم العام: يعمل دون معهد، ويحفظ آخر نسخة فقط، ويُرسل بمفتاح (المستخدم، العنصر)", async () => {
  const { api, server, state } = setup({ online: false, profile: null });
  await api.saveGeneral("smart-features", { v: 1 });
  await api.saveGeneral("smart-features", { v: 2 });
  assert.equal(api.status().pending, 1);
  state.online = true;
  const f = await api.flush();
  assert.equal(f.sent, 1);
  const c = server.calls.find((x) => x.table === "general_progress");
  assert.equal(c.opts.onConflict, "learner_user_id,item_key");
  assert.equal(c.payload.learner_user_id, "u1");
  assert.equal(JSON.stringify(c.payload.progress), JSON.stringify({ v: 2 }));
});
test("التقدم العام: مرفوض دون حساب أو بمفتاح فارغ أو بحجم كبير", async () => {
  const out = setup({ uid: null, profile: null });
  assert.equal((await out.api.saveGeneral("k", {})).error, "signed_out");
  const { api } = setup();
  assert.equal((await api.saveGeneral("", {})).error, "invalid_key");
  assert.equal((await api.saveGeneral("k", { big: "x".repeat(150001) })).error, "too_large");
  assert.equal(api.status().pending, 0);
});
test("pullGeneral يقرأ صف المستخدم نفسه فقط", async () => {
  const seen = [];
  const chain = { select() { return chain; }, eq(c, v) { seen.push([c, v]); return chain; }, maybeSingle: async () => ({ data: { item_key: "k", progress: { a: 1 }, updated_at: "t" }, error: null }) };
  const storage = memStorage();
  const api = Factory({ storage, client: () => ({ from: (t) => { seen.push(["table", t]); return chain; } }), getUserId: () => "u1", isOnline: () => true, uuid: () => "id", now: () => 1 });
  const row = await api.pullGeneral("k");
  assert.equal(row.progress.a, 1);
  assert.equal(JSON.stringify(seen), JSON.stringify([["table", "general_progress"], ["learner_user_id", "u1"], ["item_key", "k"]]));
});
test("submitGraded: يرسل الإجابات لا الدرجة، ويترجم أخطاء الخادم", async () => {
  let args = null;
  const mk2 = (res) => Factory({ storage: memStorage(), client: () => ({ rpc: async (name, a) => { args = { name, a }; return res; } }), getUserId: () => "u1", isOnline: () => true, uuid: () => "uuid-1", now: () => 1 });
  const ok = await mk2({ data: [{ r_id: "uuid-1", r_score: "7", r_max: "10" }], error: null }).submitGraded("osha-1", "اختبار OSHA", "c1", { q1: "b" });
  assert.equal(JSON.stringify(ok), JSON.stringify({ id: "uuid-1", score: 7, max: 10, verified: true }));
  assert.equal(args.name, "submit_graded_assessment");
  assert.equal(Object.keys(args.a).sort().join(), "p_answers,p_assessment_key,p_course,p_id,p_name");
  assert.ok(!("p_score" in args.a));
  await assert.rejects(mk2({ data: null, error: { message: "assessment_not_configured" } }).submitGraded("x", "n", null, {}), /غير مفعّل للاعتماد/);
  const off = Factory({ storage: memStorage(), client: () => ({}), getUserId: () => "u1", isOnline: () => false, uuid: () => "i", now: () => 1 });
  await assert.rejects(off.submitGraded("x", "n", null, {}), /اتصال/);
});
