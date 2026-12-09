import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pub = join(import.meta.dirname, "..", "public");
const SRC = readFileSync(join(pub, "supabase-account.js"), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 5));

function boot({ profile, courses = [], members = [], mine = { progress: [], results: [], enrollments: [] }, session = true }) {
  const dom = new JSDOM('<body><div id="osh-cloud-extra"></div><div id="osh-cloud-msg"></div></body>', { runScripts: "outside-only" });
  const w = dom.window, calls = [];
  const rec = (n, v) => (...a) => { calls.push([n, ...a]); return Promise.resolve(v); };
  w.OSHCloud = { getState: () => ({ session: session ? { user: { id: "me" } } : null }) };
  let prof = profile;
  w.OSHData = {
    cachedProfile: () => prof, refreshProfile: () => Promise.resolve(prof),
    status: () => ({ pending: 2, dead: 0, online: true, profile: prof }), subscribe: () => {},
    myInstitution: rec("myInstitution", { id: "i1", name: "معهد <b>تجربة</b>" }),
    listCourses: rec("listCourses", courses), listMembers: rec("listMembers", members), pullMine: rec("pullMine", mine),
    createInstitution: (n) => { calls.push(["createInstitution", n]); prof = { institution_id: "i1", role: "institution_admin" }; return Promise.resolve({ id: "i1", joinCode: "abc123abc123" }); },
    joinInstitution: rec("joinInstitution", "i1"), flush: rec("flush", { sent: 2, left: 0, reason: "" }),
    getJoinCode: rec("getJoinCode", "abc123abc123"), rotateJoinCode: rec("rotateJoinCode", "zzz"),
    createCourse: rec("createCourse", {}), setCourseStatus: rec("setCourseStatus", {}), setMemberRole: rec("setMemberRole", {}), enroll: rec("enroll", {}),
  };
  w.eval(SRC);
  w.OSHAccountUI.render();
  return { w, d: w.document, calls };
}

test("بلا معهد: تظهر خيارات الإنشاء والانضمام، والانضمام يمرّر الرمز", async () => {
  const { d, calls } = boot({ profile: { institution_id: null, role: "learner" } });
  assert.ok(d.getElementById("osh-inst-name") && d.getElementById("osh-join-code"));
  d.getElementById("osh-join-code").value = " AbC123 ";
  d.querySelector('[data-act="join"]').click(); await tick();
  assert.deepEqual(calls.find((c) => c[0] === "joinInstitution"), ["joinInstitution", "AbC123"]);
});
test("إنشاء معهد ثم عرض واجهة المدير ورمز الانضمام", async () => {
  const { d, calls } = boot({ profile: { institution_id: null, role: "learner" } });
  d.getElementById("osh-inst-name").value = "معهد أ";
  d.querySelector('[data-act="create-inst"]').click(); await tick(); await tick();
  assert.deepEqual(calls.find((c) => c[0] === "createInstitution"), ["createInstitution", "معهد أ"]);
  assert.match(d.getElementById("osh-cloud-msg").textContent, /abc123abc123/);
  assert.ok(d.querySelector('[data-act="show-code"]'), "واجهة المدير ظهرت");
});
test("المدير: الدورات والأعضاء، وأسماء المستخدمين تُهرَّب (لا حقن HTML)", async () => {
  const evil = '<img src=x onerror="window.__xss=1">';
  const { w, d } = boot({
    profile: { institution_id: "i1", role: "institution_admin" },
    courses: [{ id: "c1", title: evil, status: "published" }],
    members: [{ user_id: "me", full_name: "أنا", role: "institution_admin" }, { user_id: "u2", full_name: evil, role: "learner" }],
  });
  await tick(); await tick();
  assert.equal(d.querySelectorAll("#osh-cloud-extra img").length, 0);
  assert.equal(w.__xss, undefined);
  assert.ok(d.getElementById("osh-cloud-extra").textContent.includes("معهد <b>تجربة</b>"), "اسم المعهد يظهر نصًّا لا وسومًا");
  assert.ok(d.querySelector('[data-act="add-course"]') && d.querySelector('[data-act="enroll"]'));
  assert.equal(d.querySelectorAll("[data-role-for]").length, 1, "لا يغيّر المدير دور نفسه");
});
test("المتدرب: لا أزرار إدارة، ويرى ملخص تقدمه", async () => {
  const { d } = boot({ profile: { institution_id: "i1", role: "learner" }, mine: { progress: [1, 2], results: [1], enrollments: [1, 2, 3] } });
  await tick(); await tick();
  for (const a of ["add-course", "show-code", "rotate-code", "enroll", "status"]) assert.equal(d.querySelector(`[data-act="${a}"]`), null, a);
  assert.match(d.getElementById("osh-inst-body").textContent, /3.*1.*2/s);
});
test("زر المزامنة يستدعي flush ويعرض النتيجة", async () => {
  const { d, calls } = boot({ profile: { institution_id: "i1", role: "learner" } });
  d.querySelector('[data-act="sync"]').click(); await tick(); await tick();
  assert.ok(calls.some((c) => c[0] === "flush"));
  assert.match(d.getElementById("osh-cloud-msg").textContent, /تمت المزامنة/);
});
test("بلا جلسة: لا تُعرض واجهة", () => {
  const { d } = boot({ profile: null, session: false });
  assert.equal(d.getElementById("osh-cloud-extra").innerHTML, "");
});
test("صفحة الفحص الذاتي: سكربتها سليم وتطلب بريدًا وكلمة مرور", async () => {
  const html = readFileSync(join(pub, "supabase-selftest.html"), "utf8").replace(/<script src="[^"]+"><\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "dangerously" });
  const w = dom.window; w.supabase = {}; w.OSHDataFactory = () => ({}); w.OSH_SUPABASE_CONFIG = { url: "https://x", publishableKey: "k" };
  w.document.getElementById("go").click(); await tick();
  assert.match(w.document.getElementById("out").textContent, /أدخل بريدًا/);
});
