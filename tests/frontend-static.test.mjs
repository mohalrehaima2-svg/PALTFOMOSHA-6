import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const pub = join(import.meta.dirname, "..", "public");
const read = (f) => readFileSync(join(pub, f), "utf8");

test("every file in sw.js ASSETS exists", () => {
  const sw = read("sw.js");
  const list = sw.match(/var ASSETS = \[([\s\S]*?)\];/)[1];
  const files = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((f) => f !== "./");
  assert.ok(files.length > 10);
  for (const f of files) assert.ok(existsSync(join(pub, f)), "missing asset: " + f);
});
test("sw.js has a cache version (bump it on every release)", () => {
  assert.match(read("sw.js"), /var VERSION = "osh-dict-sample-v\d+[^"]*"/);
});
test("institution portal page exists, loads the cloud scripts, is cached offline and linked from the app", () => {
  const page = read("institution.html");
  for (const f of ["vendor/supabase-js-2.119.0.umd.js", "supabase-config.js", "supabase-cloud.js", "supabase-data.js", "supabase-account.js"]) {
    assert.ok(page.includes(f), "institution.html must load " + f);
    assert.ok(existsSync(join(pub, f)), "missing: " + f);
  }
  assert.match(read("sw.js"), /"institution\.html"/);
  assert.match(read("index.html"), /href="institution\.html"/);
});
test("manifest is valid, RTL Arabic, icons exist", () => {
  const m = JSON.parse(read("manifest.json"));
  assert.equal(m.lang, "ar"); assert.equal(m.dir, "rtl"); assert.equal(m.display, "standalone");
  for (const i of m.icons) assert.ok(existsSync(join(pub, i.src)), i.src);
});
test("index.html still loads the v18 feature scripts", () => {
  const h = read("index.html");
  assert.match(h, /feature-pack\.js/); assert.match(h, /scan-ui\.js/);
  assert.match(h, /rel="manifest"/); assert.match(h, /serviceWorker/);
});
test("v18 baseline features are still present (regression list)", () => {
  const h = read("index.html") + read("feature-pack.js") + read("scan-ui.js");
  const must = ["مساعدي", "التحدي", "المتابعة", "مساحة", "صوّر الموقع", "اختبار OSHA", "مواقف", "المفضلة", "osh_smart_features_v1", "/api/scan"];
  for (const t of must) assert.ok(h.includes(t), "feature missing: " + t);
});
test("no API keys or secrets in frontend files", () => {
  for (const f of ["index.html", "feature-pack.js", "scan-ui.js", "sw.js", "supabase-config.js", "supabase-cloud.js", "supabase-data.js", "supabase-account.js"]) {
    assert.doesNotMatch(read(f), /sk-ant-[A-Za-z0-9_-]{10,}|x-api-key|sb_secret_[A-Za-z0-9_-]{8,}/, f);
    for (const jwt of read(f).match(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g) || []) {
      const role = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).role;
      assert.notEqual(role, "service_role", f + ": مفتاح service_role في الواجهة!");
    }
  }
});

test("Supabase: المكتبة محلية ومثبتة ومحمّلة قبل طبقات الحساب والبيانات، ولا CDN", () => {
  const h = read("index.html");
  assert.doesNotMatch(h, /cdn\.jsdelivr|unpkg|cdnjs/);
  const order = ["vendor/supabase-js-2.119.0.umd.js", "supabase-config.js", "supabase-cloud.js", "supabase-data.js", "supabase-account.js"].map((f) => h.indexOf(f));
  assert.ok(order.every((x) => x > 0) && order.every((x, i) => i === 0 || x > order[i - 1]), "ترتيب التحميل");
  assert.ok(existsSync(join(pub, "vendor/supabase-js-2.119.0.umd.js")));
});
test("Supabase: المفتاح في الواجهة من نوع publishable فقط", () => {
  const c = read("supabase-config.js");
  assert.match(c, /sb_publishable_/); assert.doesNotMatch(c, /service_role|sb_secret_/);
});
test("الاختبارات تحفظ نتائجها سحابيًا عبر دالة واحدة محمية الاستدعاء", () => {
  const h = read("index.html");
  assert.equal((h.match(/window\.oshCloudResult&&oshCloudResult\(/g) || []).length, 4);
});

test("صفحات الثقة موجودة، مخزّنة دون اتصال، ومرتبطة من التطبيق وبوابة المعاهد", () => {
  const sw = read("sw.js");
  for (const f of ["privacy.html", "terms.html", "security.html"]) {
    assert.ok(existsSync(join(pub, f)), "missing " + f);
    assert.ok(sw.includes('"' + f + '"'), f + " must be in sw.js ASSETS");
    assert.ok(read("index.html").includes('href="' + f + '"'), "index.html must link " + f);
    assert.match(read(f), /lang="ar" dir="rtl"/);
  }
  assert.match(read("institution.html"), /href="privacy\.html"/);
});
test("سياسة الخصوصية تذكر معالجة الصور لدى طرف ثالث وعدم تخزينها، وشروط الاستخدام تصف الدرجات بأنها سجل تدريبي", () => {
  const priv = read("privacy.html"), terms = read("terms.html");
  assert.match(priv, /Anthropic/); assert.match(priv, /لا نحفظ الصورة/);
  assert.match(terms, /سجل تدريبي/);
  assert.match(read("security.html"), /ISO 27001/);   // الصراحة بشأن غياب الشهادة
});
test("المزامنة العامة: feature-pack يدفع ويسحب عبر OSHData ولا يستبدل بيانات جهاز غير جديد", () => {
  const f = read("feature-pack.js");
  assert.match(f, /saveGeneral/); assert.match(f, /pullGeneral/); assert.match(f, /isFreshDevice/);
  assert.match(read("supabase-data.js"), /general_progress/);
});
test("ملف 003 موجود ولا يحتوي مفاتيح سرية، ويمنع العميل من كتابة verified", () => {
  const sql = readFileSync(join(import.meta.dirname, "..", "supabase", "003_integrity_and_general_sync.sql"), "utf8");
  assert.match(sql, /grant insert \(id, institution_id/);          // إدراج بأعمدة محددة فقط
  assert.ok(!/service_role|secret/i.test(sql.replace(/--.*$/gm, "")));
  assert.match(sql, /enable row level security/);
});
test("نسخة sw.js رُفعت إلى v23 على الأقل", () => {
  const m = read("sw.js").match(/osh-dict-sample-v(\d+)/);
  assert.ok(m && Number(m[1]) >= 23);
});
