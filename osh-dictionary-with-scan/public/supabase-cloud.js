/* الدرع الذكي — طبقة الاتصال السحابي. لا تضع هنا service_role أو أي مفتاح سري. */
(function () {
  "use strict";
  var cfg = window.OSH_SUPABASE_CONFIG || {};
  var state = { client: null, session: null, status: "loading", message: "جارٍ تهيئة الاتصال السحابي…" };
  var listeners = [];
  function emit() { listeners.forEach(function (fn) { try { fn(state); } catch (e) {} }); }
  function setStatus(status, message) { state.status = status; state.message = message; emit(); }
  function client() { return state.client; }
  function subscribe(fn) { listeners.push(fn); fn(state); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; }
  function refreshSession() {
    if (!state.client) return Promise.resolve(null);
    return state.client.auth.getSession().then(function (r) {
      if (r.error) throw r.error;
      state.session = r.data.session;
      emit();
      return state.session;
    });
  }
  function ping() {
    if (!state.client) return Promise.resolve(false);
    return state.client.from("institutions").select("id").limit(1).then(function (r) {
      if (r.error) {
        if (r.error.code === "42P01" || /does not exist|schema cache/i.test(r.error.message || "")) {
          setStatus("schema", "تم إعداد بيانات الاتصال؛ يلزم إنشاء جداول المنصة من ملف SQL المرفق.");
        } else if (r.error.code === "PGRST116" || /permission|row-level security/i.test(r.error.message || "")) {
          setStatus("connected", "الاتصال بالخادم ناجح، وسيتم ضبط صلاحيات البيانات بعد تسجيل الدخول.");
        } else {
          setStatus("warning", "تعذر فحص قاعدة البيانات: " + (r.error.message || "خطأ غير معروف"));
        }
        return false;
      }
      setStatus("connected", "الاتصال السحابي يعمل.");
      return true;
    }).catch(function (e) {
      setStatus("offline", "تعذر الاتصال حاليًا. سيظل التطبيق المحلي متاحًا.");
      return false;
    });
  }
  function signIn(email, password) {
    return state.client.auth.signInWithPassword({ email: email, password: password }).then(function (r) {
      if (r.error) throw r.error;
      state.session = r.data.session; emit(); return r.data;
    });
  }
  function signUp(email, password, fullName) {
    return state.client.auth.signUp({ email: email, password: password, options: { data: { full_name: String(fullName || "").trim().slice(0, 120) } } }).then(function (r) {
      if (r.error) throw r.error;
      state.session = r.data.session; emit();
      r.data.needsConfirmation = !r.data.session;   // إن كان تأكيد البريد مفعّلًا فلا جلسة حتى يضغط المستخدم الرابط
      return r.data;
    });
  }
  function signOut() {
    return state.client.auth.signOut().then(function (r) {
      if (r.error) throw r.error;
      state.session = null; emit(); return true;
    });
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]; }); }
  function mount() {
    if (document.getElementById("osh-cloud-launcher")) return;
    var btn = document.createElement("button");
    btn.id = "osh-cloud-launcher"; btn.type = "button"; btn.innerHTML = "☁ الحساب السحابي";
    btn.setAttribute("aria-label", "فتح الحساب السحابي");
    var style = document.createElement("style");
    style.textContent = "#osh-cloud-launcher{position:fixed;z-index:20;left:12px;bottom:calc(78px + env(safe-area-inset-bottom,0px));border:1px solid rgba(255,255,255,.25);border-radius:999px;padding:10px 14px;background:#0b2e7a;color:#fff;font:700 13px inherit;box-shadow:0 4px 16px #001b4933;cursor:pointer}#osh-cloud-backdrop{position:fixed;inset:0;z-index:1000;background:#06132dcc;display:flex;align-items:center;justify-content:center;padding:16px}#osh-cloud-panel{width:min(440px,100%);max-height:90vh;overflow:auto;background:var(--card,#fff);color:var(--ink,#17243a);border:1px solid var(--line,#dbe3ef);border-radius:18px;padding:20px;box-shadow:0 20px 60px #0005;font-family:inherit}#osh-cloud-panel h2{margin:0 0 8px;font-size:20px}#osh-cloud-panel p{line-height:1.7;font-size:14px}#osh-cloud-panel label{display:block;font-size:13px;font-weight:700;margin:12px 0 5px}#osh-cloud-panel input{box-sizing:border-box;width:100%;padding:11px;border:1px solid var(--line,#ccd5e2);border-radius:9px;background:var(--bg,#fff);color:var(--ink,#17243a);font:inherit}#osh-cloud-panel .osh-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}#osh-cloud-panel button{border:0;border-radius:9px;padding:10px 13px;font:700 13px inherit;cursor:pointer}#osh-cloud-panel .primary{background:#1458c7;color:white}#osh-cloud-panel .secondary{background:var(--line,#e7edf5);color:var(--ink,#17243a)}#osh-cloud-msg{padding:10px;border-radius:9px;background:var(--bg,#f4f7fb);font-size:13px;line-height:1.6;margin-top:12px}#osh-cloud-close{float:left}";
    document.head.appendChild(style); document.body.appendChild(btn);
    function open() {
      if (document.getElementById("osh-cloud-backdrop")) return;
      var back = document.createElement("div"); back.id = "osh-cloud-backdrop";
      back.innerHTML = '<section id="osh-cloud-panel" dir="rtl" role="dialog" aria-modal="true" aria-labelledby="osh-cloud-title"><button id="osh-cloud-close" class="secondary" type="button">إغلاق</button><h2 id="osh-cloud-title">الحساب السحابي — الدرع الذكي</h2><p id="osh-cloud-state">' + esc(state.message) + '</p><div id="osh-cloud-account"></div><div id="osh-cloud-extra"></div><div id="osh-cloud-form"><label for="osh-cloud-name">الاسم (عند إنشاء حساب جديد)</label><input id="osh-cloud-name" type="text" autocomplete="name" maxlength="120"><label for="osh-cloud-email">البريد الإلكتروني</label><input id="osh-cloud-email" type="email" autocomplete="email" placeholder="name@example.com"><label for="osh-cloud-password">كلمة المرور</label><input id="osh-cloud-password" type="password" autocomplete="current-password" minlength="8" placeholder="8 أحرف على الأقل"><div class="osh-actions"><button class="primary" id="osh-cloud-login" type="button">تسجيل الدخول</button><button class="secondary" id="osh-cloud-signup" type="button">إنشاء حساب</button></div></div><div id="osh-cloud-msg">يعمل التطبيق محليًا دون إنترنت. تسجيل الدخول والمزامنة السحابية يحتاجان اتصالًا بالإنترنت وإنشاء جداول قاعدة البيانات.</div></section>';
      document.body.appendChild(back);
      function close() { back.remove(); }
      back.addEventListener("click", function (e) { if (e.target === back) close(); });
      back.querySelector("#osh-cloud-close").onclick = close;
      var msg = back.querySelector("#osh-cloud-msg");
      function formValues() { return { email: back.querySelector("#osh-cloud-email").value.trim(), password: back.querySelector("#osh-cloud-password").value }; }
      function run(action) {
        var v = formValues();
        if (!v.email || !v.password || v.password.length < 8) { msg.textContent = "أدخل بريدًا إلكترونيًا صحيحًا وكلمة مرور من 8 أحرف على الأقل."; return; }
        msg.textContent = "جارٍ التنفيذ…";
        action(v.email, v.password).then(function () {
          msg.textContent = "تمت العملية بنجاح."; updatePanel(back); ping();
        }).catch(function (e) { if (e && e.quiet) return; msg.textContent = e.message || "تعذر إكمال العملية."; });
      }
      back.querySelector("#osh-cloud-login").onclick = function () { run(signIn); };
      back.querySelector("#osh-cloud-signup").onclick = function () {
        var nm = back.querySelector("#osh-cloud-name").value;
        run(function (e, p) { return signUp(e, p, nm).then(function (d) { if (d.needsConfirmation) { msg.textContent = "تم إنشاء الحساب. افتح رابط التأكيد المرسل إلى بريدك ثم سجّل الدخول."; throw { quiet: true }; } return d; }); });
      };
      updatePanel(back);
    }
    function updatePanel(back) {
      if (!back || !back.isConnected) return;
      var s = state.session;
      back.querySelector("#osh-cloud-state").textContent = state.message;
      var account = back.querySelector("#osh-cloud-account");
      if (s && s.user) {
        back.querySelector("#osh-cloud-form").style.display = "none";
        account.innerHTML = '<p><b>الحساب الحالي:</b> ' + esc(s.user.email) + '</p><button class="secondary" id="osh-cloud-logout" type="button">تسجيل الخروج</button>';
        account.querySelector("#osh-cloud-logout").onclick = function () { signOut().then(function () { updatePanel(back); }).catch(function (e) { back.querySelector("#osh-cloud-msg").textContent = e.message; }); };
      } else { back.querySelector("#osh-cloud-form").style.display = "block"; account.innerHTML = ""; }
      if (window.OSHAccountUI) window.OSHAccountUI.render();
    }
    btn.addEventListener("click", open);
  }
  if (!cfg.url || !cfg.publishableKey) { setStatus("warning", "إعدادات Supabase غير مكتملة."); return; }
  if (!window.supabase || !window.supabase.createClient) { setStatus("warning", "تعذر تحميل مكتبة الاتصال السحابي. تحقق من الإنترنت."); return; }
  try {
    state.client = window.supabase.createClient(cfg.url, cfg.publishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    state.client.auth.onAuthStateChange(function (_event, session) { state.session = session; emit(); });
    refreshSession().then(function () { return ping(); }).catch(function () { setStatus("offline", "تعذر استعادة جلسة الحساب. سيظل التطبيق المحلي متاحًا."); });
    window.OSHCloud = { client: client, subscribe: subscribe, refreshSession: refreshSession, ping: ping, signIn: signIn, signUp: signUp, signOut: signOut, getState: function () { return state; } };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
  } catch (e) { setStatus("warning", "تعذر تهيئة الاتصال السحابي."); }
})();
