import test from "node:test";
import assert from "node:assert/strict";
import { makeDb, addUser, as, asAnon, tryAs } from "./helpers/pg-harness.mjs";

// سيناريو أساسي: معهد A (مدير + مدرب + متدربان) ومعهد B (مدير) ومستخدم خارجي
async function world() {
  const db = await makeDb();
  const u = {};
  for (const n of ["adminA", "trainerA", "l1", "l2", "adminB", "lonely"]) u[n] = await addUser(db, n);
  const a = (await as(db, u.adminA, "select * from create_institution('معهد أ')")).rows[0];
  const b = (await as(db, u.adminB, "select * from create_institution('معهد ب')")).rows[0];
  const codeA = (await as(db, u.adminA, "select get_join_code() c")).rows[0].c;
  await as(db, u.trainerA, "select join_institution($1)", [codeA]);
  await as(db, u.l1, "select join_institution($1)", [codeA]);
  await as(db, u.l2, "select join_institution($1)", [codeA]);
  await as(db, u.adminA, "update profiles set role='trainer' where user_id=$1", [u.trainerA]);
  const cA = (await as(db, u.adminA, "insert into courses(institution_id,title,status,created_by) values ($1,'دورة أ','published',auth.uid()) returning id", [a.new_institution_id])).rows[0].id;
  const cB = (await as(db, u.adminB, "insert into courses(institution_id,title,status,created_by) values ($1,'دورة ب','published',auth.uid()) returning id", [b.new_institution_id])).rows[0].id;
  await as(db, u.adminA, "insert into enrollments(institution_id,course_id,learner_user_id) values ($1,$2,$3)", [a.new_institution_id, cA, u.l1]);
  return { db, u, A: a.new_institution_id, B: b.new_institution_id, cA, cB, codeA };
}

test("إنشاء مدير معهد: يُربط ملفه تلقائيًا ويصبح institution_admin", async () => {
  const { db, u, A, codeA } = await world();
  const p = (await as(db, u.adminA, "select institution_id, role from profiles where user_id = auth.uid()")).rows[0];
  assert.equal(p.institution_id, A); assert.equal(p.role, "institution_admin");
  assert.match(codeA, /^[0-9a-f]{12}$/);
});
test("لا ينشئ المستخدم معهدًا ثانيًا ولا يمرّ اسم غير صالح ولا مجهول", async () => {
  const { db, u } = await world();
  assert.match((await tryAs(db, u.adminA, "select * from create_institution('آخر')")).err, /already_in_institution/);
  assert.match((await tryAs(db, u.lonely, "select * from create_institution('x')")).err, /invalid_name/);
  await assert.rejects(asAnon(db, "select * from create_institution('معهد')"), /permission denied|not_authenticated/);
  assert.match((await tryAs(db, "", "select * from create_institution('معهد')")).err, /not_authenticated/);
});
test("الإدراج المباشر في institutions ممنوع (المسار الوحيد RPC)", async () => {
  const { db, u } = await world();
  assert.equal((await tryAs(db, u.lonely, "insert into institutions(name, owner_user_id) values ('x', auth.uid())")).ok, false);
});
test("الانضمام برمز: صحيح، حساس لحالة الأحرف، خاطئ مرفوض، ومرة واحدة فقط", async () => {
  const { db, u, A, codeA } = await world();
  assert.equal((await as(db, u.lonely, "select join_institution($1) i", [codeA.toUpperCase()])).rows[0].i, A);
  assert.match((await tryAs(db, u.lonely, "select join_institution($1)", [codeA])).err, /already_in_institution/);
  const x = await addUser(db, "x");
  assert.match((await tryAs(db, x, "select join_institution('000000000000')")).err, /invalid_code/);
});
test("رمز الانضمام مخفي عن المتدرب والمدرب ويقرؤه المدير فقط", async () => {
  const { db, u, A, codeA } = await world();
  assert.equal((await tryAs(db, u.l1, "select join_code from institutions")).ok, false);
  assert.equal((await tryAs(db, u.trainerA, "select join_code from institutions")).ok, false);
  assert.equal((await as(db, u.l1, "select get_join_code() c")).rows[0].c, null);
  assert.equal((await as(db, u.trainerA, "select get_join_code() c")).rows[0].c, null);
  assert.equal((await tryAs(db, u.l1, "select id, name from institutions")).n, 1);
  const fresh = (await as(db, u.adminA, "select rotate_join_code() c")).rows[0].c;
  assert.notEqual(fresh, codeA);
  const x = await addUser(db, "x2");
  assert.match((await tryAs(db, x, "select join_institution($1)", [codeA])).err, /invalid_code/);
  assert.match((await tryAs(db, u.l1, "select rotate_join_code()")).err, /not_admin/);
  void A;
});
test("المدير والمدرب ينشئان دورات؛ المتدرب لا ينشئ ولا يعدّل", async () => {
  const { db, u, A, cA } = await world();
  assert.equal((await tryAs(db, u.trainerA, "insert into courses(institution_id,title) values ($1,'دورة مدرب')", [A])).ok, true);
  assert.equal((await tryAs(db, u.l1, "insert into courses(institution_id,title) values ($1,'x')", [A])).ok, false);
  assert.equal((await tryAs(db, u.l1, "update courses set title='hack' where id=$1", [cA])).n, 0);
});
test("المتدرب لا يرفع صلاحيته ولا يغيّر معهده", async () => {
  const { db, u, B } = await world();
  assert.equal((await tryAs(db, u.l1, "update profiles set role='institution_admin' where user_id=auth.uid()")).n, 0);
  assert.equal((await tryAs(db, u.l1, "update profiles set institution_id=$1 where user_id=auth.uid()", [B])).n, 0);
  assert.equal((await tryAs(db, u.l1, "update institutions set name='x'")).n, 0);
});
test("التسجيل: لا دورة ولا متدرب من معهد آخر", async () => {
  const { db, u, A, B, cA, cB } = await world();
  assert.equal((await tryAs(db, u.adminA, "insert into enrollments(institution_id,course_id,learner_user_id) values ($1,$2,$3)", [A, cA, u.l2])).ok, true);
  assert.equal((await tryAs(db, u.adminA, "insert into enrollments(institution_id,course_id,learner_user_id) values ($1,$2,$3)", [A, cB, u.l2])).ok, false);
  assert.equal((await tryAs(db, u.adminA, "insert into enrollments(institution_id,course_id,learner_user_id) values ($1,$2,$3)", [A, cA, u.adminB])).ok, false);
  // الثغرة القديمة: مدير ب يسجّل نفسه في دورة أ
  assert.equal((await tryAs(db, u.adminB, "insert into enrollments(institution_id,course_id,learner_user_id) values ($1,$2,$3)", [B, cA, u.adminB])).ok, false);
  assert.equal((await tryAs(db, u.l1, "insert into enrollments(institution_id,course_id,learner_user_id) values ($1,$2,$3)", [A, cA, u.l1])).ok, false);
});
test("التقدم: إدراج ثم تحديث متكرر (upsert) للمتدرب المسجّل فقط", async () => {
  const { db, u, A, cA } = await world();
  const ins = "insert into learner_progress(institution_id,course_id,learner_user_id,item_key,progress) values ($1,$2,auth.uid(),'m1',$3) on conflict (course_id,learner_user_id,item_key) do update set progress=excluded.progress, updated_at=now()";
  assert.equal((await tryAs(db, u.l1, ins, [A, cA, '{"done":1}'])).ok, true);
  assert.equal((await tryAs(db, u.l1, ins, [A, cA, '{"done":2}'])).ok, true);   // كان يفشل في المخطط الأول
  assert.deepEqual((await as(db, u.l1, "select progress from learner_progress")).rows[0].progress, { done: 2 });
  assert.equal((await tryAs(db, u.l2, ins, [A, cA, '{"done":1}'])).ok, false);  // غير مسجّل
  await db.exec(`update enrollments set status='withdrawn' where learner_user_id='${u.l1}'`);
  assert.equal((await tryAs(db, u.l1, ins, [A, cA, '{"done":3}'])).ok, false);  // منسحب
});
test("التقدم: المتدرب لا يكتب باسم غيره، والمدرب يرى التقدم، والمتدرب الآخر لا يراه", async () => {
  const { db, u, A, cA } = await world();
  await as(db, u.l1, "insert into learner_progress(institution_id,course_id,learner_user_id,item_key) values ($1,$2,auth.uid(),'m1')", [A, cA]);
  assert.equal((await tryAs(db, u.l1, "insert into learner_progress(institution_id,course_id,learner_user_id,item_key) values ($1,$2,$3,'m2')", [A, cA, u.l2])).ok, false);
  assert.equal((await tryAs(db, u.trainerA, "select 1 from learner_progress")).n, 1);
  assert.equal((await tryAs(db, u.l2, "select 1 from learner_progress")).n, 0);
});
test("النتائج: المتدرب يحفظ نتيجته فقط، لا لغيره ولا لدورة معهد آخر، ولا يقرأ نتائج غيره", async () => {
  const { db, u, A, cA, cB } = await world();
  const q = "insert into assessment_results(institution_id,course_id,learner_user_id,assessment_name,score,max_score) values ($1,$2,$3,'اختبار',8,10)";
  assert.equal((await tryAs(db, u.l1, q, [A, cA, u.l1])).ok, true);       // كان يفشل
  assert.equal((await tryAs(db, u.l1, q, [A, null, u.l1])).ok, true);     // اختبار عام بلا دورة
  assert.equal((await tryAs(db, u.l1, q, [A, cA, u.l2])).ok, false);      // باسم غيره
  assert.equal((await tryAs(db, u.l1, q, [A, cB, u.l1])).ok, false);      // دورة معهد آخر
  assert.equal((await tryAs(db, u.l2, q, [A, cA, u.l2])).ok, false);      // غير مسجّل
  assert.equal((await tryAs(db, u.l2, "select 1 from assessment_results")).n, 0);
  assert.equal((await tryAs(db, u.trainerA, "select 1 from assessment_results")).n, 2);
  assert.equal((await tryAs(db, u.l1, "delete from assessment_results")).n, 0);    // لا حذف
  assert.equal((await tryAs(db, u.l1, "update assessment_results set score=10")).n, 0); // لا تعديل
});
test("العزل بين المعاهد: لا قراءة ولا كتابة عبر الحدود", async () => {
  const { db, u, A, cA, cB } = await world();
  await as(db, u.l1, "insert into learner_progress(institution_id,course_id,learner_user_id,item_key) values ($1,$2,auth.uid(),'m1')", [A, cA]);
  await as(db, u.l1, "insert into assessment_results(institution_id,course_id,learner_user_id,assessment_name,score,max_score) values ($1,$2,auth.uid(),'t',1,2)", [A, cA]);
  for (const t of ["enrollments", "learner_progress", "assessment_results"]) {
    assert.equal((await tryAs(db, u.adminB, `select 1 from ${t}`)).n, 0, t);
  }
  assert.deepEqual((await as(db, u.adminB, "select id from courses")).rows.map((r) => r.id), [cB]); // دورته فقط
  assert.equal((await tryAs(db, u.adminB, "select 1 from profiles")).n, 1);   // نفسه فقط
  assert.equal((await tryAs(db, u.adminB, "select 1 from institutions")).n, 1);
  assert.equal((await tryAs(db, u.adminB, "update courses set title='x' where id=$1", [cA])).n, 0);
  assert.equal((await tryAs(db, u.adminB, "delete from courses where id=$1", [cA])).n, 0);
  assert.equal((await tryAs(db, u.adminB, "update profiles set role='learner' where user_id=$1", [u.adminA])).n, 0);
});
test("المستخدم بلا معهد لا يرى شيئًا ولا يكتب في الجداول", async () => {
  const { db, u, A, cA } = await world();
  for (const t of ["courses", "enrollments", "learner_progress", "assessment_results"]) assert.equal((await tryAs(db, u.lonely, `select 1 from ${t}`)).n, 0, t);
  assert.equal((await tryAs(db, u.lonely, "insert into courses(institution_id,title) values ($1,'x')", [A])).ok, false);
  void cA;
});
test("الدورات غير المنشورة لا يراها المتدرب", async () => {
  const { db, u, A } = await world();
  await as(db, u.adminA, "insert into courses(institution_id,title,status) values ($1,'مسودة','draft')", [A]);
  assert.equal((await as(db, u.l1, "select count(*)::int c from courses")).rows[0].c, 1);
  assert.equal((await as(db, u.adminA, "select count(*)::int c from courses")).rows[0].c, 2);
});
test("الزائر anon لا يصل إلى أي جدول", async () => {
  const { db } = await world();
  for (const t of ["institutions", "profiles", "courses", "enrollments", "learner_progress", "assessment_results"])
    await assert.rejects(asAnon(db, `select 1 from ${t}`), /permission denied/, t);
});
test("المخطط الأصلي وحده يُثبت العيوب التي يعالجها الإصلاح (حارس رجوع)", async () => {
  const db = await makeDb({ patch: false });
  const admin = await addUser(db, "ad"); const l = await addUser(db, "l");
  const inst = (await as(db, admin, "insert into institutions(name, owner_user_id) values ('م', auth.uid()) returning id")).rows[0].id;
  assert.equal((await tryAs(db, admin, "update profiles set institution_id=$1, role='institution_admin' where user_id=auth.uid()", [inst])).n, 0);
  assert.equal((await tryAs(db, admin, "insert into courses(institution_id,title) values ($1,'x')", [inst])).ok, false);
  void l;
});
test("إعادة إرسال نتيجة بنفس المعرّف (ON CONFLICT DO NOTHING) لا تكرّر ولا تفشل للمتدرب", async () => {
  const { db, u, A, cA } = await world();
  const id = "11111111-1111-4111-8111-111111111111";
  const q = "insert into assessment_results(id,institution_id,course_id,learner_user_id,assessment_name,score,max_score) values ($1,$2,$3,auth.uid(),'اختبار',8,10) on conflict (id) do nothing";
  assert.equal((await tryAs(db, u.l1, q, [id, A, cA])).ok, true);
  assert.equal((await tryAs(db, u.l1, q, [id, A, cA])).ok, true);
  assert.equal((await as(db, u.l1, "select count(*)::int c from assessment_results")).rows[0].c, 1);
  // معرّف يخص متدربًا آخر: لا يستطيع الكتابة فوقه ولا استنتاج وجوده (تجاهل صامت أو رفض)
  assert.equal((await tryAs(db, u.l2, q.replace("'اختبار'", "'اختبار'"), [id, A, cA])).ok, false); // l2 غير مسجّل في الدورة
});


// ───── 003: سلامة النتائج ─────
const ins = "insert into assessment_results(institution_id, course_id, learner_user_id, assessment_name, score, max_score) values ($1,$2,auth.uid(),'اختبار',$3,$4)";
test("003: المتدرب يسجّل نتيجته كسجل تدريبي (verified=false) ولا يستطيع ادعاء التوثيق", async () => {
  const { db, u, A, cA } = await world();
  assert.equal((await tryAs(db, u.l1, ins, [A, cA, 7, 10])).ok, true);
  const row = (await as(db, u.l1, "select verified, source from assessment_results where learner_user_id = auth.uid()")).rows[0];
  assert.equal(row.verified, false); assert.equal(row.source, "client");
  assert.equal((await tryAs(db, u.l1, "insert into assessment_results(institution_id, learner_user_id, assessment_name, score, max_score, verified) values ($1, auth.uid(), 'x', 10, 10, true)", [A])).ok, false);
  assert.equal((await tryAs(db, u.l1, "insert into assessment_results(institution_id, learner_user_id, assessment_name, score, max_score, source) values ($1, auth.uid(), 'x', 10, 10, 'server')", [A])).ok, false);
});
test("003: لا درجة أعلى من الحد الأقصى", async () => {
  const { db, u, A, cA } = await world();
  assert.equal((await tryAs(db, u.l1, ins, [A, cA, 11, 10])).ok, false);
});
test("003: مفاتيح الإجابات غير مقروءة ولا قابلة للكتابة من العميل", async () => {
  const { db, u } = await world();
  await db.exec("insert into assessment_keys(assessment_key, question_id, correct_answer) values ('t1','q1','b')");
  assert.equal((await tryAs(db, u.l1, "select * from assessment_keys")).ok, false);
  assert.equal((await tryAs(db, u.adminA, "select * from assessment_keys")).ok, false);
  assert.equal((await tryAs(db, u.adminA, "insert into assessment_keys(assessment_key, question_id, correct_answer) values ('t1','q9','a')")).ok, false);
});
test("003: submit_graded_assessment يحتسب الدرجة من المفاتيح ويوثّق النتيجة", async () => {
  const { db, u, cA } = await world();
  await db.exec("insert into assessment_keys(assessment_key, question_id, correct_answer, points) values ('t1','q1','b',1),('t1','q2','d',1),('t1','q3','a',2)");
  const id = "11111111-1111-4111-8111-111111111111";
  const r = (await as(db, u.l1, "select * from submit_graded_assessment($1,'t1','اختبار',$2,$3::jsonb)", [id, cA, JSON.stringify({ q1: "b", q2: "x", q3: "a" })])).rows[0];
  assert.equal(Number(r.r_score), 3); assert.equal(Number(r.r_max), 4);
  const row = (await as(db, u.l1, "select verified, source, score, max_score from assessment_results where id = $1", [id])).rows[0];
  assert.equal(row.verified, true); assert.equal(row.source, "server"); assert.equal(Number(row.score), 3);
  // إعادة المحاولة بالمعرّف نفسه لا تكرّر السجل
  await as(db, u.l1, "select * from submit_graded_assessment($1,'t1','اختبار',$2,$3::jsonb)", [id, cA, JSON.stringify({ q1: "b" })]);
  assert.equal((await as(db, u.l1, "select count(*)::int c from assessment_results where id = $1", [id])).rows[0].c, 1);
});
test("003: submit_graded_assessment يرفض غير المسجّل وغير المفعّل وغير المصادَق", async () => {
  const { db, u, cA, cB } = await world();
  await db.exec("insert into assessment_keys(assessment_key, question_id, correct_answer) values ('t1','q1','b')");
  const id = () => "22222222-2222-4222-8222-" + String(Math.floor(Math.random() * 1e12)).padStart(12, "0");
  const call = (who, key, course) => tryAs(db, who, "select * from submit_graded_assessment($1,$2,'n',$3,'{}'::jsonb)", [id(), key, course]);
  assert.match((await call(u.l2, "t1", cA)).err, /not_enrolled/);
  assert.match((await call(u.l1, "t1", cB)).err, /not_enrolled/);
  assert.match((await call(u.l1, "nope", cA)).err, /assessment_not_configured/);
  assert.match((await call(u.lonely, "t1", null)).err, /no_institution/);
  assert.match((await call("", "t1", null)).err, /not_authenticated/);
});

// ───── 003: التقدم العام ─────
test("003: general_progress يخص صاحبه وحده (لا المدرب ولا المدير ولا معهد آخر)", async () => {
  const { db, u } = await world();
  const put = (who, owner) => tryAs(db, who, "insert into general_progress(learner_user_id, item_key, progress) values ($1,'smart-features','{\"a\":1}'::jsonb)", [owner]);
  assert.equal((await put(u.l1, u.l1)).ok, true);
  assert.equal((await put(u.l2, u.l1)).ok, false);           // لا كتابة باسم غيره
  assert.equal((await put(u.lonely, u.lonely)).ok, true);    // يعمل دون معهد
  for (const who of [u.l2, u.trainerA, u.adminA, u.adminB]) {
    assert.equal((await tryAs(db, who, "select * from general_progress where learner_user_id = $1", [u.l1])).n, 0);
    assert.equal((await tryAs(db, who, "update general_progress set progress = '{}'::jsonb where learner_user_id = $1", [u.l1])).n, 0);
    assert.equal((await tryAs(db, who, "delete from general_progress where learner_user_id = $1", [u.l1])).n, 0);
  }
  assert.equal((await tryAs(db, u.l1, "select * from general_progress")).n, 1);
  assert.equal((await tryAs(db, u.l1, "update general_progress set progress = '{\"a\":2}'::jsonb")).n, 1);
});
test("003: general_progress يرفض حجمًا كبيرًا", async () => {
  const { db, u } = await world();
  const big = JSON.stringify({ x: "y".repeat(200001) });
  assert.equal((await tryAs(db, u.l1, "insert into general_progress(learner_user_id, item_key, progress) values (auth.uid(),'k',$1::jsonb)", [big])).ok, false);
});
