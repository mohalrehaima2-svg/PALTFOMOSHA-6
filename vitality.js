/* الدرع الذكي — الحيوية والجاذبية (v24). يُحمَّل بعد feature-pack.js.
   لا يغيّر منطق التطبيق: يراقب الواجهة ويضيف طبقة حركة وتحفيز فقط. */
(function () {
  "use strict";
  var list = document.getElementById("list");
  if (!list) return;

  var reduce = false;
  try { reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}

  /* ---------- 1) دخول متدرج عند تبديل الشاشة ---------- */
  var animateUntil = 0;
  function stagger() {
    var kids = list.children, n = 0;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (k.classList.contains("vt-in")) continue;
      k.style.setProperty("--vi", Math.min(n++, 10));
      k.classList.add("vt-in");
    }
  }
  new MutationObserver(function () {
    animateUntil = Date.now() + 700;
    stagger();
  }).observe(document.body, { attributes: true, attributeFilter: ["data-tab"] });

  /* ---------- 2) احتفال ---------- */
  var COLORS = ["#FFC21A", "#19C8F5", "#1E6BFF", "#19C98E", "#FF9A1F"];
  function burst(x, y, n, spread) {
    if (reduce) return;
    var wrap = document.createElement("div");
    wrap.className = "vt-conf";
    for (var i = 0; i < n; i++) {
      var p = document.createElement("i"), a = Math.random() * Math.PI * 2, d = (0.35 + Math.random() * 0.65) * spread;
      p.style.left = x + "px";
      p.style.top = y + "px";
      p.style.background = COLORS[i % COLORS.length];
      p.style.setProperty("--dx", Math.round(Math.cos(a) * d) + "px");
      p.style.setProperty("--dy", Math.round(Math.sin(a) * d - spread * 0.25 + 60) + "px");
      p.style.setProperty("--rot", Math.round(Math.random() * 720 - 360) + "deg");
      p.style.setProperty("--t", (0.8 + Math.random() * 0.7).toFixed(2) + "s");
      wrap.appendChild(p);
    }
    document.body.appendChild(wrap);
    setTimeout(function () { if (wrap.parentNode) wrap.remove(); }, 1700);
  }
  function buzz(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {} }

  /* ---------- 3) تحسين بطاقات الاختبار ---------- */
  var lastAns = "", lastRes = "";
  function enhance() {
    /* شريط تقدم السؤال */
    var cards = list.querySelectorAll(".card");
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i], cnt = c.querySelector(".count");
      if (!cnt || c.querySelector(".vt-pg")) continue;
      var m = cnt.textContent.match(/(\d+)\s*من\s*(\d+)/);
      if (m && +m[2] > 0) {
        var pg = document.createElement("div");
        pg.className = "vt-pg";
        pg.setAttribute("aria-hidden", "true");
        pg.innerHTML = '<i style="width:' + Math.round((+m[1] / +m[2]) * 100) + '%"></i>';
        cnt.insertAdjacentElement("afterend", pg);
      }
      /* حلقة النتيجة النهائية */
      var cen = c.querySelector(".cen"), pm = cen && cen.textContent.match(/\((\d+)%\)/);
      if (pm && !c.querySelector(".vt-ring")) {
        var pc = Math.min(100, +pm[1]), ok = pc >= 70, key = cen.textContent;
        var ring = document.createElement("div");
        ring.className = "vt-ring" + (ok ? "" : " low");
        ring.style.setProperty("--vt-p", pc);
        ring.innerHTML = "<span>" + pc + "%</span>";
        var msg = document.createElement("p");
        msg.className = "vt-msg";
        msg.textContent = pc >= 90 ? "ممتاز! أداء رائع" : ok ? "أحسنت، نجحت!" : "قريب جدًا، أعد المحاولة";
        c.insertBefore(msg, c.firstChild);
        c.insertBefore(ring, c.firstChild);
        if (ok && key !== lastRes) {
          lastRes = key;
          var r = ring.getBoundingClientRect();
          burst(r.left + r.width / 2, Math.max(r.top + r.height / 2, 120), 70, 260);
          buzz([30, 40, 30]);
        }
      }
    }
    /* تغذية راجعة فورية للإجابة */
    var okEl = list.querySelector(".opt.ok");
    if (okEl) {
      var card = okEl.closest(".card"), q = card && card.querySelector(".count"),
          key2 = (q ? q.textContent : "") + "|" + (card ? card.textContent.length : 0);
      if (key2 !== lastAns) {
        lastAns = key2;
        if (!card.querySelector(".opt.bad")) {
          var b = okEl.getBoundingClientRect();
          burst(b.left + b.width / 2, b.top + b.height / 2, 26, 140);
          buzz(25);
        } else buzz([60, 40, 60]);
      }
    } else lastAns = "";
  }

  /* ---------- 4) شريط الإنجاز اليومي في الرئيسية ---------- */
  function ymd() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function dailyDone() {
    try {
      var D = JSON.parse(localStorage.getItem("osh_smart_features_v1") || "{}"), a = D.daily || {};
      if (a.date !== ymd()) return 0;
      return (a.quiz ? 1 : 0) + (a.check ? 1 : 0) + (a.review ? 1 : 0);
    } catch (e) { return 0; }
  }
  var FLAME = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c.6 3.2-1.2 4.7-2.7 6.3C7.6 10 6 11.7 6 14.4A6 6 0 0 0 12 21a6 6 0 0 0 6-6.2c0-2.2-1-3.8-2.2-5.2-.4 1.3-1 2-1.8 2.4C14.4 8.4 13.6 4.6 12 2z"/></svg>';
  function strip() {
    var st = 0, p = 0;
    try { if (typeof streak === "function") st = streak(); } catch (e) {}
    try { if (typeof stats === "function" && typeof window.pts === "function") p = window.pts(stats()); } catch (e) {}
    var n = dailyDone(), pct = Math.round((n / 3) * 100);
    return '<button type="button" class="vt-strip" data-go="ac" aria-label="تحدي اليوم وسلسلة الأيام">' +
      '<span class="vt-flame' + (st ? "" : " off") + '">' + FLAME + "<b>" + st + "</b></span>" +
      '<span class="vt-mid"><strong>' + (n >= 3 ? "اكتمل تحدي اليوم! 🎉" : "تحدي اليوم " + n + "/3") + "</strong>" +
      "<small>" + (st > 1 ? st + " أيام متتالية، حافظ على شعلتك" : "ابدأ سلسلة أيامك اليوم") + "</small>" +
      '<span class="vt-bar"><i style="width:' + pct + '%"></i></span></span>' +
      '<span class="vt-pts"><b>' + p + "</b>نقطة</span></button>";
  }
  if (typeof homeView === "function") {
    var _hv = homeView;
    homeView = function () {
      var h = _hv(), s = strip(), i = h.indexOf('<div class="obs">');
      if (i < 0) i = h.indexOf('<p class="hnote">');
      return i < 0 ? h + s : h.slice(0, i) + s + h.slice(i);
    };
  }

  /* ---------- ربط المراقب الرئيسي ---------- */
  var raf = 0;
  new MutationObserver(function () {
    if (Date.now() < animateUntil) stagger();
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(enhance);
  }).observe(list, { childList: true, subtree: true });

  try { if (typeof render === "function" && typeof tab !== "undefined" && tab === "home") render(); } catch (e) {}
  stagger();
})();
