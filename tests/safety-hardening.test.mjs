import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeDb, addUser, as, tryAs } from "./helpers/pg-harness.mjs";

const SB = join(import.meta.dirname, "..", "supabase");
const run = (db, f) => db.exec(readFileSync(join(SB, f), "utf8"));

// محاكاة storage في Supabase بالقدر اللازم لسياسات 004 و005
const STORAGE_STUB = `
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema storage to authenticated, anon;
  grant select, insert, delete on storage.objects to authenticated;
  grant execute on function storage.foldername(text) to authenticated, anon;
`;

async function world() {
  const db = await makeDb();
  await db.exec(STORAGE_STUB);
  await run(db, "004_safety_reports.sql");
  // في Supabase تُمنح صلاحيات الجداول الجديدة افتراضيًا للأدوار؛ ثم تقيّدها 005
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;
                 grant execute on all functions in schema public to authenticated, anon;`);
  await run(db, "005_hardening.sql");
  await run(db, "005_hardening.sql"); // آمن لإعادة التشغيل

  const u = {};
  for (const n of ["admin", "insp", "insp2", "sup", "trainee", "other"]) u[n] = await addUser(db, n);
  const inst = (await as(db, u.admin, "select * from create_institution('معهد')")).rows[0];
  const code = (await as(db, u.admin, "select get_join_code() c")).rows[0].c;
  for (const n of ["insp", "insp2", "sup", "trainee"]) await as(db, u[n], "select join_institution($1)", [code]);
  await as(db, u.admin, "update profiles set safety_role='inspector' where user_id=$1", [u.insp]);
  await as(db, u.admin, "update profiles set safety_role='inspector' where user_id=$1", [u.insp2]);
  await as(db, u.admin, "update profiles set safety_role='safety_supervisor' where user_id=$1", [u.sup]);
  return { db, u, I: inst.new_institution_id };
}

const newReport = (db, uid, I, status = "draft") =>
  tryAs(db, uid, `insert into safety_reports(institution_id, report_type, status, created_by, summary)
                  values ($1,'routine',$2, auth.uid(), 'ملخص') returning id`, [I, status]);

test("الدور الافتراضي لمن ينضم هو trainee: لا يكتب ولا يقرأ التقارير", async () => {
  const { db, u, I } = await world();
  assert.equal((await as(db, u.trainee, "select safety_my_role() r")).rows[0].r, "trainee");
  const r = await newReport(db, u.insp, I);
  assert.equal(r.ok, true);
  assert.equal((await tryAs(db, u.trainee, "select id from safety_reports")).n, 0);
  assert.equal((await newReport(db, u.trainee, I)).ok, false);
});

test("لا يمكن إدراج تقرير بحالة متقدمة ولا بمراجع/معتمد مُعبّأ", async () => {
  const { db, u, I } = await world();
  for (const st of ["approved", "reviewed", "closed", "returned"]) {
    assert.equal((await newReport(db, u.insp, I, st)).ok, false, st);
  }
  assert.equal((await tryAs(db, u.insp, `insert into safety_reports(institution_id, report_type, status, created_by, approved_by)
      values ($1,'routine','draft', auth.uid(), auth.uid())`, [I])).ok, false);
  assert.equal((await newReport(db, u.insp, I, "submitted")).ok, true);
});

test("سجل الاعتماد لا يُكتب يدويًا، ويكتبه الـtrigger", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  const forged = await tryAs(db, u.sup, `insert into safety_approvals(institution_id, report_id, actor_id, action, action_label)
      values ($1,$2, auth.uid(), 'approved', 'الاعتماد النهائي')`, [I, id]);
  assert.equal(forged.ok, false);
  const rows = (await as(db, u.admin, "select action from safety_approvals where report_id=$1", [id])).rows;
  assert.deepEqual(rows.map((x) => x.action), ["created"]);
});

test("مسار الاعتماد الكامل: draft ← submitted ← reviewed ← approved ← closed", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  const setStatus = (uid, s) => tryAs(db, uid, "update safety_reports set status=$2 where id=$1", [id, s]);
  assert.equal((await setStatus(u.insp, "approved")).ok, false);      // قفز مباشر
  assert.equal((await setStatus(u.insp2, "submitted")).n, 0);          // ليس منشئه
  assert.equal((await setStatus(u.insp, "submitted")).ok, true);
  assert.equal((await setStatus(u.insp, "reviewed")).ok === false || (await setStatus(u.insp, "reviewed")).n === 0, true);
  assert.equal((await setStatus(u.sup, "reviewed")).ok, true);
  const r1 = (await as(db, u.admin, "select reviewed_by from safety_reports where id=$1", [id])).rows[0];
  assert.equal(r1.reviewed_by, u.sup);
  assert.equal((await setStatus(u.sup, "approved")).ok, false);        // المشرف لا يعتمد نهائيًا
  assert.equal((await setStatus(u.admin, "approved")).ok, true);
  assert.equal((await setStatus(u.admin, "closed")).ok, true);
  // الإدراج الذاتي لحقل المراجع لا ينجح
  assert.equal((await tryAs(db, u.admin, "update safety_reports set reviewed_by=$2 where id=$1", [id, u.other])).ok, true);
  assert.equal((await as(db, u.admin, "select reviewed_by from safety_reports where id=$1", [id])).rows[0].reviewed_by, u.sup);
});

test("قفل المحتوى بعد الإرسال وثبات created_by والترقيم", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  // في المسودة يعدّل المنشئ
  assert.equal((await tryAs(db, u.insp, "update safety_reports set summary='معدّل' where id=$1", [id])).n, 1);
  // لا يغيّر المنشئ أو رقم التقرير
  assert.match((await tryAs(db, u.insp, "update safety_reports set created_by=$2 where id=$1", [id, u.insp2])).err, /safety_immutable_field/);
  assert.match((await tryAs(db, u.insp, "update safety_reports set report_no='X' where id=$1", [id])).err, /safety_immutable_field/);
  await as(db, u.insp, "update safety_reports set status='submitted' where id=$1", [id]);
  // بعد الإرسال: المنشئ لا يعدّل (سياسة) والمدير لا يعدّل المحتوى (trigger)
  assert.equal((await tryAs(db, u.insp, "update safety_reports set summary='تلاعب' where id=$1", [id])).n, 0);
  assert.match((await tryAs(db, u.admin, "update safety_reports set summary='تلاعب' where id=$1", [id])).err, /safety_report_locked/);
  // ملاحظة المراجعة مسموحة
  assert.equal((await tryAs(db, u.sup, "update safety_reports set review_note='ملاحظة' where id=$1", [id])).ok, true);
  // وبعد الإعادة للتعديل يعود المحتوى قابلًا للتعديل
  await as(db, u.sup, "update safety_reports set status='returned', review_note='عدّل' where id=$1", [id]);
  assert.equal((await tryAs(db, u.insp, "update safety_reports set summary='بعد الإعادة' where id=$1", [id])).n, 1);
});

test("الملاحظات: تُضاف على مسودة المنشئ فقط، ومحتواها يُقفل بعد الإرسال، ومسار المعالجة يبقى", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  const addF = (uid) => tryAs(db, uid, `insert into safety_findings(institution_id, report_id, title, description, severity)
      values ($1,$2,'ملاحظة','وصف','high') returning id`, [I, id]);
  assert.equal((await addF(u.insp2)).ok, false);   // مفتش آخر
  assert.equal((await addF(u.trainee)).ok, false);
  const f = await addF(u.insp);
  assert.equal(f.ok, true);
  await as(db, u.insp, "update safety_reports set status='submitted' where id=$1", [id]);
  assert.equal((await addF(u.insp)).ok, false);    // بعد الإرسال
  const fid = f.rows[0].id;
  assert.match((await tryAs(db, u.insp2, "update safety_findings set severity='low' where id=$1", [fid])).err, /safety_finding_locked/);
  assert.match((await tryAs(db, u.insp, "update safety_findings set report_id=$2 where id=$1", [fid, id])).err ?? "", /safety_immutable_field|^$/);
  assert.equal((await tryAs(db, u.insp2, "update safety_findings set status='in_progress' where id=$1", [fid])).n, 1);
});

test("المتدرب لا يرى الملاحظات ولا الاعتمادات ولا الصور، والمفتش يراها", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  const fid = (await as(db, u.insp, `insert into safety_findings(institution_id, report_id, title, description, severity)
      values ($1,$2,'م','و','low') returning id`, [I, id])).rows[0].id;
  const path = `${I}/${id}/${fid}/a.jpg`;
  assert.equal((await tryAs(db, u.insp, `insert into safety_report_photos(institution_id, report_id, finding_id, storage_path, uploaded_by)
      values ($1,$2,$3,$4, auth.uid())`, [I, id, fid, path])).ok, true);
  for (const t of ["safety_findings", "safety_approvals", "safety_report_photos"]) {
    assert.equal((await tryAs(db, u.trainee, `select 1 from ${t}`)).n, 0, t);
    assert.ok((await tryAs(db, u.insp, `select 1 from ${t}`)).n >= 1, t);
  }
});

test("الصور: مسار لا يطابق المعهد/التقرير/الملاحظة مرفوض، ومنشئ آخر مرفوض", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  const fid = (await as(db, u.insp, `insert into safety_findings(institution_id, report_id, title, description, severity)
      values ($1,$2,'م','و','low') returning id`, [I, id])).rows[0].id;
  const ins = (uid, path) => tryAs(db, uid, `insert into safety_report_photos(institution_id, report_id, finding_id, storage_path, uploaded_by)
      values ($1,$2,$3,$4, auth.uid())`, [I, id, fid, path]);
  assert.equal((await ins(u.insp, "ما/علاقة/بالتقرير.jpg")).ok, false);
  assert.equal((await ins(u.insp, `${I}/${id}/${fid}/ok.jpg`)).ok, true);
  assert.equal((await ins(u.insp2, `${I}/${id}/${fid}/x.jpg`)).ok, false);
});

test("التخزين: قراءة الصور تتبع رؤية التقرير، والرفع لمنشئ تقرير مفتوح فقط", async () => {
  const { db, u, I } = await world();
  const id = (await newReport(db, u.insp, I)).rows[0].id;
  const name = `${I}/${id}/f1/a.jpg`;
  assert.equal((await tryAs(db, u.insp, "insert into storage.objects(bucket_id, name) values ('safety-evidence', $1)", [name])).ok, true);
  assert.equal((await tryAs(db, u.insp2, "insert into storage.objects(bucket_id, name) values ('safety-evidence', $1)", [`${I}/${id}/f1/b.jpg`])).ok, false);
  assert.equal((await tryAs(db, u.trainee, "select 1 from storage.objects where bucket_id='safety-evidence'")).n, 0);
  assert.equal((await tryAs(db, u.insp2, "select 1 from storage.objects where bucket_id='safety-evidence'")).n, 1);
  await as(db, u.insp, "update safety_reports set status='submitted' where id=$1", [id]);
  assert.equal((await tryAs(db, u.insp, "insert into storage.objects(bucket_id, name) values ('safety-evidence', $1)", [`${I}/${id}/f1/c.jpg`])).ok, false);
});
