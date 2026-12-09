import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
test('تقارير السلامة: الواجهة والستايل محمّلان ومخزنان في PWA', () => {
  const html=read('../public/index.html'), sw=read('../public/sw.js');
  assert.match(html,/safety-reports\.css/); assert.match(html,/safety-reports\.js/);
  assert.match(sw,/safety-reports\.js/); assert.match(sw,/safety-reports\.css/);
  assert.ok(existsSync(new URL('../public/safety-reports.js',import.meta.url)));
});
test('تقارير السلامة: الأنواع الخمسة وتصنيف الخطورة الرباعي موجودة', () => {
  const js=read('../public/safety-reports.js'), sql=read('../supabase/004_safety_reports.sql');
  for(const type of ['photo','routine','corrective','followup','incident']) assert.ok(js.includes('"'+type+'"'));
  for(const level of ['critical','high','medium','low']) assert.ok(sql.includes("'"+level+"'"));
  assert.match(sql,/enable row level security/i); assert.match(sql,/safety_guard_report_transition/);
});
test('تحليل الصور لا يُعرض كاعتماد آلي ويحتاج موافقة قبل الإرسال', () => {
  const js=read('../public/safety-reports.js');
  assert.match(js,/ai_consent/); assert.match(js,/اقتراح أولي فقط/);
  assert.match(js,/لا يعتمد النظام على تحليل الصورة وحده/);
});
