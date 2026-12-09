// بيئة Postgres محلية (PGlite) تحاكي Supabase: أدوار anon/authenticated ودالة auth.uid()
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SB = join(import.meta.dirname, "..", "..", "supabase");

export async function makeDb({ patch = true } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
  `);
  const run = (f) => db.exec(readFileSync(join(SB, f), "utf8").replace(/create extension if not exists pgcrypto;/g, ""));
  await run("schema.sql");
  // صلاحيات Supabase الافتراضية: الجداول والدوال مفتوحة للأدوار، والتقييد يتم بـ RLS
  await db.exec(`grant usage on schema public to authenticated, anon;
    grant select, insert, update, delete on all tables in schema public to authenticated;
    grant execute on all functions in schema public to authenticated, anon;`);
  if (patch) { await run("002_rls_fixes.sql"); await run("003_integrity_and_general_sync.sql"); }
  return db;
}
export async function addUser(db, name) {
  const r = await db.query("insert into auth.users(email, raw_user_meta_data) values ($1, $2) returning id", [name + "@t.io", JSON.stringify({ full_name: name })]);
  return r.rows[0].id;
}
async function asRole(db, role, uid, sql, params) {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub','${uid || ""}', false);`);
  try { return await db.query(sql, params); }
  finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub','', false);`); }
}
export const as = (db, uid, sql, params = []) => asRole(db, "authenticated", uid, sql, params);
export const asAnon = (db, sql, params = []) => asRole(db, "anon", "", sql, params);
export async function tryAs(db, uid, sql, params = []) {
  try { const r = await as(db, uid, sql, params); // affectedRows لأوامر الكتابة بلا RETURNING، وعدد الصفوف المُرجعة لما سواها (SELECT تُرجع affectedRows=0 دائمًا)
    const isWrite = /^\s*(insert|update|delete)\b/i.test(sql) && !/\breturning\b/i.test(sql);
    return { ok: true, rows: r.rows, n: isWrite ? r.affectedRows : r.rows.length }; }
  catch (e) { return { ok: false, err: e.message }; }
}
