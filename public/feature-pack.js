/* Smart Shield enhancement pack v1.1 — local-first, Arabic UI */
(function () {
  "use strict";

  var KEY = "osh_smart_features_v1";
  var panel = "assistant";
  var D = load();

  function load() {
    try {
      return JSON.parse(localStorage.getItem(KEY) || "{}") || {};
    } catch (e) {
      return {};
    }
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(D));
    } catch (e) {}
    schedulePush();
  }

  /* مزامنة اختيارية مع الحساب السحابي (صف واحد خاص بصاحبه). تعمل فقط بعد تسجيل الدخول.
     القاعدة: آخر كتابة تغلب. ولا يُستبدل ما على هذا الجهاز بنسخة السحابة إلا إن كان الجهاز جديدًا (لا نشاط ولا بيانات). */
  var SYNC_KEY = "smart-features";
  var syncTimer = null;
  function schedulePush() {
    if (!window.OSHData || !window.OSHData.saveGeneral) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      try {
        window.OSHData.saveGeneral(SYNC_KEY, D).catch(function () {});
      } catch (e) {}
    }, 1500);
  }
  function nonEmpty(v) {
    if (Array.isArray(v)) return v.some(nonEmpty);
    if (v && typeof v === "object") return Object.keys(v).some(function (k) { return nonEmpty(v[k]); });
    if (typeof v === "string") return v.trim().length > 0;
    return !!v;
  }
  function isFreshDevice() {
    var a = D.activity || {};
    return !D.last && !a.quiz && !a.check && !a.review && !nonEmpty(D.space);
  }
  function adoptRemote(remote) {
    if (!remote || typeof remote !== "object" || Array.isArray(remote)) return false;
    Object.keys(D).forEach(function (k) { delete D[k]; });
    Object.keys(remote).forEach(function (k) { D[k] = remote[k]; });
    try { localStorage.setItem(KEY, JSON.stringify(D)); } catch (e) {}
    return true;
  }
  function startSync() {
    if (!window.OSHCloud || !window.OSHData || !window.OSHData.pullGeneral) return;
    var lastUid = null;
    window.OSHCloud.subscribe(function (st) {
      var u = st && st.session && st.session.user ? st.session.user.id : null;
      if (!u) { lastUid = null; return; }
      if (u === lastUid) return;
      lastUid = u;
      if (!isFreshDevice()) { schedulePush(); return; }
      window.OSHData.pullGeneral(SYNC_KEY).then(function (row) {
        if (row && row.progress && isFreshDevice()) adoptRemote(row.progress);
      }).catch(function () {});
    });
  }
  window.addEventListener("load", startSync);

  function today() {
    var d = new Date();
    return (
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0")
    );
  }

  function escx(v) {
    if (typeof esc === "function") return esc(String(v == null ? "" : v));
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      }[c];
    });
  }

  if (!D.last || typeof D.last !== "object") D.last = { tab: "all", label: "القاموس" };
  if (!D.daily || typeof D.daily !== "object") D.daily = {};
  if (!D.space || typeof D.space !== "object" || Array.isArray(D.space)) {
    D.space = { items: [], notes: "", plan: [] };
  }
  if (!Array.isArray(D.space.items)) D.space.items = [];
  if (!Array.isArray(D.space.plan)) D.space.plan = [];
  if (typeof D.space.notes !== "string") D.space.notes = "";
  if (!D.activity || typeof D.activity !== "object") D.activity = { quiz: 0, check: 0, review: 0 };

  var day = today();
  if (D.daily.date !== day) {
    D.daily = { date: day, quiz: 0, check: 0, review: 0, claimed: false };
  }

  function remember(label, t) {
    D.last = { label: label || "متابعة التعلم", tab: t || "all", at: Date.now() };
    save();
  }

  function points() {
    var a = D.daily || {};
    return (a.quiz ? 10 : 0) + (a.check ? 10 : 0) + (a.review ? 10 : 0) + (a.claimed ? 20 : 0);
  }

  function recommendation() {
    var p = (window.PF && PF.p) || {};
    var s = (window.OB && OB.sec) || "bld";
    var job = String(p.t || "").toLowerCase();
    if (/عامل|worker/.test(job)) {
      return { title: "أساسيات الوقاية الشخصية", desc: "ابدأ بمراجعة معدات الوقاية ومخاطر بيئة العمل.", go: "tr" };
    }
    if (/مشرف|supervisor|مفتش|inspector/.test(job)) {
      return { title: "التفتيش وقوائم الفحص", desc: "راجع المصطلحات والإجراءات والتدريبات الميدانية.", go: "sc" };
    }
    if (/مهندس|engineer/.test(job)) {
      return { title: "تحليل المخاطر", desc: "انتقل إلى المواقف الميدانية ثم اختبر معرفتك في OSHA.", go: "os" };
    }
    if (s === "oil") return { title: "سلامة النفط والغاز", desc: "راجع تصاريح العمل والمواد الخطرة والعزل.", go: "tr" };
    if (s === "fac") return { title: "سلامة المصانع", desc: "ابدأ بفحص الآلات والضوضاء ومعدات الوقاية.", go: "tr" };
    return { title: "سلامة مواقع الإنشاءات", desc: "راجع السقالات والحفريات والعمل على ارتفاع.", go: "os" };
  }

  function card(t, b) {
    return '<section class="card"><strong>' + escx(t) + "</strong>" + b + "</section>";
  }

  function panelButtons() {
    var list = [
      ["assistant", "مساعدي"],
      ["daily", "تحدي اليوم"],
      ["space", "مساحتي"],
      ["alerts", "المتابعة"]
    ];
    return (
      '<div class="sf-tabs">' +
      list
        .map(function (x) {
          return (
            '<button type="button" class="chip" data-sf-panel="' +
            x[0] +
            '" aria-pressed="' +
            (panel === x[0]) +
            '">' +
            x[1] +
            "</button>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function assistantHtml() {
    var r = recommendation();
    var last = D.last || {};
    return card(
      "مرحباً بك في مساعد الدرع الذكي",
      "<p>توصيات عملية حسب مجال العمل، مع حفظ آخر نشاط محلياً على هذا الجهاز.</p>" +
        '<div class="sf-reco"><small>اقتراح مناسب لمجالك</small><h3>' +
        escx(r.title) +
        "</h3><p>" +
        escx(r.desc) +
        '</p><button type="button" class="more sf-reco-btn" data-sf-go="' +
        escx(r.go) +
        '">ابدأ الآن</button></div>' +
        '<div class="sf-last"><b>متابعة من حيث توقفت</b><p>' +
        escx(last.label || "القاموس") +
        '</p><button type="button" class="chip" data-sf-resume="1">متابعة النشاط</button></div>' +
        '<div class="sf-grid">' +
        '<button type="button" class="sf-tile" data-sf-panel="daily">تحدي السلامة اليومي</button>' +
        '<button type="button" class="sf-tile" data-sf-panel="space">مساحة السلامة الشخصية</button>' +
        '<button type="button" class="sf-tile" data-sf-panel="alerts">المهام والمراجعات</button>' +
        "</div>"
    );
  }

  function dailyHtml() {
    var a = D.daily;
    var countDone = [a.quiz, a.check, a.review].filter(Boolean).length;
    var done = !!(a.quiz && a.check && a.review);
    return card(
      "تحدي السلامة اليومي",
      "<p>ثلاث خطوات قصيرة مرتبطة بالأنشطة داخل التطبيق. كل خطوة تمنح 10 نقاط.</p>" +
        '<div class="sf-task"><span>الإجابة عن سؤال في الاختبارات</span><b>' +
        (a.quiz ? "✓ مكتمل" : "10 نقاط") +
        '</b><button type="button" class="chip" data-sf-go="os">اذهب للاختبارات</button></div>' +
        '<div class="sf-task"><span>مراجعة بطاقة أو مصطلح</span><b>' +
        (a.check ? "✓ مكتمل" : "10 نقاط") +
        '</b><button type="button" class="chip" data-sf-go="all">افتح القاموس</button></div>' +
        '<div class="sf-task"><span>تحديث سجل المراجعة (SRS)</span><b>' +
        (a.review ? "✓ مكتمل" : "10 نقاط") +
        '</b><button type="button" class="chip" data-sf-go="tr">ابدأ المراجعة</button></div>' +
        '<div class="sf-bar"><i style="width:' +
        Math.round((countDone / 3) * 100) +
        '%"></i></div>' +
        "<p><b>إنجاز اليوم: " +
        countDone +
        "/3</b> — نقاط اليوم: " +
        points() +
        "</p>" +
        (done && !a.claimed
          ? '<button type="button" class="more" data-sf-claim="1">استلام مكافأة إكمال التحدي (+20)</button>'
          : done
          ? '<b class="sf-success">اكتمل تحدي اليوم. أحسنت!</b>'
          : '<small class="sf-muted">تُحتسب الخطوات عند تنفيذ النشاط الفعلي داخل التطبيق.</small>')
    );
  }

  function spaceHtml() {
    var sp = D.space;
    var itemsHtml = sp.items.length
      ? '<div class="sf-list">' +
        sp.items
          .map(function (x, i) {
            return (
              "<label><input type='checkbox' data-sf-item='" +
              i +
              "' " +
              (x.done ? "checked" : "") +
              "><span class='" +
              (x.done ? "sf-done" : "") +
              "'>" +
              escx(x.text) +
              "</span><button type='button' class='chip' data-sf-del='" +
              i +
              "'>حذف</button></label>"
            );
          })
          .join("") +
        "</div>"
      : '<p class="sf-muted">لا توجد مهام شخصية بعد.</p>';

    return card(
      "مساحة السلامة الشخصية",
      "<p>أنشئ قوائم متابعة وملاحظات وخطة تعلم. تُحفظ البيانات محلياً على هذا الجهاز.</p>" +
        '<div class="sf-form"><input id="sf-new-item" type="text" placeholder="أضف مهمة أو بند فحص شخصياً"><button type="button" class="more" style="margin:0" data-sf-add="item">إضافة</button></div>' +
        itemsHtml +
        '<label class="sf-label">ملاحظاتي المهنية<textarea id="sf-notes" rows="4" placeholder="دوّن ملاحظاتك أو المخاطر التي تريد متابعتها...">' +
        escx(sp.notes) +
        '</textarea></label><button type="button" class="more" style="margin:0" data-sf-save-notes="1">حفظ الملاحظات</button>' +
        "<hr>" +
        '<label class="sf-label">خطة التعلم الأسبوعية<textarea id="sf-plan" rows="3" placeholder="مثال: مراجعة 10 مصطلحات، إكمال نموذج اختبار">' +
        escx(sp.plan.join("\n")) +
        '</textarea></label><button type="button" class="more" style="margin:0" data-sf-save-plan="1">حفظ الخطة</button>'
    );
  }

  function alertsHtml() {
    var sp = D.space;
    var open = sp.items.filter(function (x) {
      return !x.done;
    }).length;
    var dueCount = 0;
    try {
      if (typeof SRS !== "undefined" && typeof pick === "function" && typeof due === "function") {
        dueCount = pick().filter(due).length;
      }
    } catch (e) {}

    return card(
      "لوحة التنبيهات والمتابعة",
      '<div class="sf-alert"><b>' +
        open +
        "</b><span>مهام شخصية غير مكتملة</span><button type='button' class='chip' data-sf-panel='space'>راجع</button></div>" +
        '<div class="sf-alert"><b>' +
        dueCount +
        "</b><span>مصطلحات مستحقة للمراجعة بحسب سجل المراجعة</span><button type='button' class='chip' data-sf-go='tr'>راجع الآن</button></div>" +
        '<div class="sf-alert"><b>' +
        (D.daily && D.daily.claimed ? "مكتمل" : "قيد المتابعة") +
        "</b><span>تحدي السلامة اليومي</span><button type='button' class='chip' data-sf-panel='daily'>عرض التحدي</button></div>" +
        '<p class="sf-muted">التنبيهات مبنية على البيانات المحفوظة محلياً في هذا المتصفح.</p>'
    );
  }

  function renderToolsBox() {
    var listEl = document.getElementById("list");
    var cntEl = document.getElementById("count");
    if (!listEl) return;
    if (cntEl) cntEl.textContent = "";

    var body =
      panel === "daily"
        ? dailyHtml()
        : panel === "space"
        ? spaceHtml()
        : panel === "alerts"
        ? alertsHtml()
        : assistantHtml();

    listEl.innerHTML =
      '<div class="about"><strong>مساعد الدرع الذكي</strong><p style="margin:4px 0 0">أدوات شخصية للتعلم والمتابعة المهنية على هذا الجهاز.</p></div>' +
      panelButtons() +
      body;
  }

  function ensureNavButton() {
    var navEl = document.getElementById("nav");
    if (!navEl) return;
    if (!navEl.querySelector('[data-n="tools"]')) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nb";
      btn.dataset.n = "tools";
      btn.setAttribute("aria-pressed", "false");
      btn.innerHTML = '<span aria-hidden="true">🛡️</span>مساعدي';
      navEl.appendChild(btn);
    }
    navEl.querySelectorAll(".nb").forEach(function (b) {
      var k = b.dataset.n;
      var active = k === "tools" ? tab === "tools" : k === "d" ? ["tr", "sc", "os", "tools"].indexOf(tab) < 0 : tab === k;
      b.setAttribute("aria-pressed", String(active));
    });
    document.body.setAttribute("data-mode", ["tr", "sc", "os", "tools"].indexOf(tab) >= 0 ? "x" : "d");
  }

  if (typeof window.render === "function") {
    var origRender = window.render;
    window.render = function () {
      if (typeof tab !== "undefined" && tab === "tools") {
        ensureNavButton();
        renderToolsBox();
        return;
      }
      var res = origRender.apply(this, arguments);
      ensureNavButton();
      return res;
    };
  }

  document.addEventListener(
    "click",
    function (e) {
      var navBtn = e.target.closest("#nav [data-n]");
      if (navBtn && navBtn.dataset.n === "tools") {
        e.preventDefault();
        e.stopImmediatePropagation();
        tab = "tools";
        remember("مساعد الدرع الذكي", "tools");
        window.scrollTo(0, 0);
        if (typeof reset === "function") reset();
        if (typeof pushNav === "function") pushNav();
        return;
      }

      var actBtn = e.target.closest(
        "[data-sf-panel],[data-sf-go],[data-sf-resume],[data-sf-claim],[data-sf-add],[data-sf-save-notes],[data-sf-save-plan],[data-sf-del]"
      );
      if (!actBtn) return;

      if (actBtn.dataset.sfPanel) {
        panel = actBtn.dataset.sfPanel;
        renderToolsBox();
        return;
      }

      if (actBtn.dataset.sfGo) {
        var targetTab = actBtn.dataset.sfGo;
        remember("متابعة: " + targetTab, targetTab);
        tab = targetTab;
        window.scrollTo(0, 0);
        if (typeof reset === "function") reset();
        if (typeof pushNav === "function") pushNav();
        return;
      }

      if (actBtn.dataset.sfResume) {
        var nextTab = (D.last && D.last.tab) || "all";
        tab = nextTab;
        if (tab === "tools") panel = "assistant";
        window.scrollTo(0, 0);
        if (typeof reset === "function") reset();
        if (typeof pushNav === "function") pushNav();
        return;
      }

      if (actBtn.dataset.sfClaim) {
        if (D.daily.quiz && D.daily.check && D.daily.review) {
          D.daily.claimed = true;
          save();
          renderToolsBox();
        }
        return;
      }

      if (actBtn.dataset.sfAdd === "item") {
        var inp = document.getElementById("sf-new-item");
        var val = inp ? inp.value.trim() : "";
        if (val) {
          D.space.items.push({ text: val, done: false, created: Date.now() });
          save();
          renderToolsBox();
        }
        return;
      }

      if (actBtn.dataset.sfSaveNotes) {
        var notesEl = document.getElementById("sf-notes");
        D.space.notes = notesEl ? notesEl.value : "";
        save();
        if (typeof toast === "function") toast("تم حفظ الملاحظات على هذا الجهاز");
        return;
      }

      if (actBtn.dataset.sfSavePlan) {
        var planEl = document.getElementById("sf-plan");
        var rawPlan = planEl ? planEl.value : "";
        D.space.plan = rawPlan
          .split("\n")
          .map(function (line) {
            return line.trim();
          })
          .filter(Boolean);
        save();
        if (typeof toast === "function") toast("تم حفظ خطة التعلم");
        return;
      }

      if (actBtn.dataset.sfDel !== undefined) {
        var idx = +actBtn.dataset.sfDel;
        if (idx >= 0 && idx < D.space.items.length) {
          D.space.items.splice(idx, 1);
          save();
          renderToolsBox();
        }
      }
    },
    true
  );

  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t && t.matches("[data-sf-item]")) {
      var i = +t.dataset.sfItem;
      if (D.space.items[i]) {
        D.space.items[i].done = t.checked;
        save();
        renderToolsBox();
      }
    }
  });

  var beforeSrs = "";
  try {
    beforeSrs = JSON.stringify(window.SRS || {});
  } catch (e) {}

  document.addEventListener("click", function () {
    setTimeout(function () {
      if (typeof tab !== "undefined" && (tab === "os" || tab === "sc")) {
        D.daily.quiz = 1;
        D.activity.quiz = (D.activity.quiz || 0) + 1;
        save();
      }
      if (typeof tab !== "undefined" && tab === "all") {
        D.daily.check = 1;
        D.activity.check = (D.activity.check || 0) + 1;
        save();
      }
      try {
        var nowSrs = JSON.stringify(window.SRS || {});
        if (nowSrs && nowSrs !== beforeSrs) {
          D.daily.review = 1;
          D.activity.review = (D.activity.review || 0) + 1;
          beforeSrs = nowSrs;
          save();
        }
      } catch (e) {}
    }, 0);
  });

  var style = document.createElement("style");
  style.textContent =
    ".sf-tabs{display:flex;gap:7px;overflow-x:auto;padding:4px 0 12px}" +
    ".sf-tabs .chip[aria-pressed='true']{background:var(--hv);color:var(--hvink);border-color:var(--hvink);font-weight:700}" +
    ".sf-reco{padding:14px;border-radius:12px;background:linear-gradient(135deg,#0b2e7a,#087eaa);color:#fff;margin:12px 0}" +
    ".sf-reco h3{margin:6px 0;font-size:1.05rem}.sf-reco p{margin:0 0 10px;color:#e8f5ff}" +
    ".sf-reco-btn{background:#fff;color:#10222b;border-color:#fff}" +
    ".sf-last{padding:12px;border:1px solid var(--line);border-radius:10px;margin-top:10px;background:var(--card)}" +
    ".sf-last p{margin:4px 0 8px}" +
    ".sf-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px}" +
    ".sf-tile{border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:10px;padding:12px;font:inherit;font-weight:700;cursor:pointer}" +
    ".sf-task,.sf-alert{display:flex;align-items:center;gap:10px;justify-content:space-between;border-bottom:1px solid var(--line);padding:10px 0}" +
    ".sf-task span,.sf-alert span{flex:1}" +
    ".sf-task b,.sf-alert b{white-space:nowrap;color:var(--blue)}" +
    ".sf-bar{height:8px;border-radius:99px;background:var(--line);overflow:hidden;margin:10px 0}" +
    ".sf-bar i{display:block;height:100%;background:var(--green)}" +
    ".sf-form{display:flex;gap:8px;margin:12px 0}" +
    ".sf-form input,.sf-label textarea{min-width:0;flex:1;width:100%;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--bg);color:var(--ink);font:inherit}" +
    ".sf-list label{display:flex;align-items:center;gap:9px;padding:9px 0;border-bottom:1px solid var(--line);cursor:pointer}" +
    ".sf-list label span{flex:1}.sf-done{text-decoration:line-through;opacity:.6}" +
    ".sf-label{display:block;margin:14px 0 8px;font-weight:700}" +
    ".sf-label textarea{display:block;margin-top:6px}" +
    ".sf-muted{font-size:.85rem;color:var(--mut)}" +
    ".sf-success{color:var(--green);display:block;margin-top:6px}" +
    ".sf-alert{flex-wrap:wrap}.sf-alert b{font-size:1.2rem;min-width:24px;text-align:center}" +
    "@media(max-width:420px){.sf-task{flex-wrap:wrap}.sf-task span{flex-basis:60%}.sf-grid{grid-template-columns:1fr}}";
  document.head.appendChild(style);

  save();
  ensureNavButton();
})();
