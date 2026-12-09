/* الدرع الذكي — واجهة المعهد والدورات داخل لوحة «الحساب السحابي». تعتمد على OSHCloud وOSHData. */
(function () {
  "use strict";
  var ROLE = { institution_admin: "مدير معهد", trainer: "مدرب", learner: "متدرب" };
  var STATUS = { draft: "مسودة", published: "منشورة", archived: "مؤرشفة" };
  var busy = false, tried = {}, lastKey = null;

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); }
  function el() { return document.getElementById("osh-cloud-extra"); }
  function say(msg) { var m = document.getElementById("osh-cloud-msg"); if (m) m.textContent = msg; }
  function fail(e) { say((e && e.message) || "تعذر إكمال العملية."); }

  function syncLine() {
    var st = OSHData.status();
    var t = st.pending ? "بانتظار المزامنة: " + st.pending + (st.online ? "" : " (لا يوجد اتصال)") : "كل شيء متزامن ✓";
    if (st.dead) t += " — عناصر رُفضت من الخادم: " + st.dead;
    return '<p class="osh-sync" id="osh-sync-line">' + esc(t) + ' <button type="button" class="secondary" data-act="sync">مزامنة الآن</button></p>';
  }

  function render() {
    var box = el();
    if (!box) return;
    var s = window.OSHCloud && OSHCloud.getState().session;
    if (!s || !s.user || !window.OSHData) { box.innerHTML = ""; return; }
    var prof = OSHData.cachedProfile();
    var h = syncLine();
    if (!prof && !tried[s.user.id]) {   // لا ملف محفوظ على هذا الجهاز: حمّله قبل عرض خيارات "ابدأ"
      tried[s.user.id] = true;
      box.innerHTML = h + "<p>جارٍ تحميل ملفك…</p>";
      OSHData.refreshProfile().then(render, function () { box.innerHTML = syncLine() + "<p>تعذر تحميل ملفك؛ تحقق من الاتصال ثم أعد فتح هذه النافذة.</p>"; tried[s.user.id] = false; });
      return;
    }
    lastKey = (prof && prof.institution_id) + "|" + (prof && prof.role);
    if (!prof || !prof.institution_id) {
      h += '<h3>ابدأ</h3><p>اختر: إنشاء معهد جديد وأنت مديره، أو الانضمام إلى معهد برمز من مديره.</p>' +
        '<label for="osh-inst-name">اسم المعهد الجديد</label><input id="osh-inst-name" maxlength="120" placeholder="مثال: معهد السلامة المهنية">' +
        '<div class="osh-actions"><button class="primary" type="button" data-act="create-inst">إنشاء معهد</button></div>' +
        '<label for="osh-join-code">أو رمز الانضمام</label><input id="osh-join-code" dir="ltr" autocomplete="off" placeholder="12 حرفًا">' +
        '<div class="osh-actions"><button class="secondary" type="button" data-act="join">انضمام</button></div>';
      box.innerHTML = h; return;
    }
    h += '<p><b>صفتك:</b> ' + esc(ROLE[prof.role] || prof.role) + '</p><div id="osh-inst-body">جارٍ التحميل…</div>';
    box.innerHTML = h;
    loadBody(prof);
  }

  function loadBody(prof) {
    var staff = prof.role === "institution_admin" || prof.role === "trainer";
    var admin = prof.role === "institution_admin";
    var jobs = [OSHData.myInstitution().catch(function () { return null; }), OSHData.listCourses().catch(function () { return []; })];
    if (staff) jobs.push(OSHData.listMembers().catch(function () { return []; }));
    else jobs.push(OSHData.pullMine().catch(function () { return null; }));
    Promise.all(jobs).then(function (r) {
      var body = document.getElementById("osh-inst-body"); if (!body) return;
      var inst = r[0], courses = r[1] || [], third = r[2];
      var h = inst ? '<p><b>المعهد:</b> ' + esc(inst.name) + '</p>' : "";
      if (admin) h += '<div class="osh-actions"><button class="secondary" type="button" data-act="show-code">إظهار رمز الانضمام</button><button class="secondary" type="button" data-act="rotate-code">تجديد الرمز</button></div><p id="osh-code-out" dir="ltr"></p>';
      h += "<h3>الدورات</h3>";
      h += courses.length ? "<ul>" + courses.map(function (c) {
        return "<li>" + esc(c.title) + " — " + esc(STATUS[c.status] || c.status) +
          (staff ? ' <button type="button" class="secondary" data-act="status" data-id="' + esc(c.id) + '" data-to="' + (c.status === "published" ? "archived" : "published") + '">' + (c.status === "published" ? "أرشفة" : "نشر") + "</button>" : "") + "</li>";
      }).join("") + "</ul>" : "<p>لا توجد دورات بعد.</p>";
      if (staff) h += '<label for="osh-course-title">دورة جديدة (تُحفظ مسودة)</label><input id="osh-course-title" maxlength="160" placeholder="عنوان الدورة"><div class="osh-actions"><button class="primary" type="button" data-act="add-course">إضافة دورة</button></div>';
      if (staff) {
        var members = third || [];
        h += "<h3>الأعضاء</h3>";
        h += members.length ? "<ul>" + members.map(function (m) {
          var self = m.user_id === OSHCloud.getState().session.user.id;
          var opts = courses.filter(function (c) { return c.status === "published"; }).map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.title) + "</option>"; }).join("");
          return "<li>" + esc(m.full_name || "بلا اسم") + " — " + esc(ROLE[m.role] || m.role) +
            (!self && admin ? ' <select data-role-for="' + esc(m.user_id) + '" aria-label="الدور"><option value="learner"' + (m.role === "learner" ? " selected" : "") + '>متدرب</option><option value="trainer"' + (m.role === "trainer" ? " selected" : "") + '>مدرب</option></select>' : "") +
            (m.role === "learner" && opts ? ' <select data-course-for="' + esc(m.user_id) + '" aria-label="الدورة">' + opts + '</select> <button type="button" class="secondary" data-act="enroll" data-id="' + esc(m.user_id) + '">تسجيل</button>' : "") + "</li>";
        }).join("") + "</ul>" : "<p>لا أعضاء بعد.</p>";
      } else if (third) {
        h += "<h3>تقدمي</h3><p>دوراتي المسجّل بها: " + third.enrollments.length + " — نتائجي المحفوظة: " + third.results.length + " — عناصر تقدم محفوظة: " + third.progress.length + "</p>";
      }
      body.innerHTML = h;
    });
  }

  function onClick(e) {
    var b = e.target.closest && e.target.closest("[data-act]");
    if (!b || !el() || !el().contains(b) || busy) return;
    var act = b.getAttribute("data-act"), v = function (id) { var i = document.getElementById(id); return i ? i.value.trim() : ""; };
    var done = function (msg) { busy = false; if (msg) say(msg); render(); };
    var oops = function (err) { busy = false; fail(err); };
    busy = true;
    if (act === "sync") { say("جارٍ المزامنة…"); OSHData.flush().then(function (r) { done(r.reason === "network" || r.reason === "offline" ? "لا يوجد اتصال الآن؛ ستُرسل البيانات تلقائيًا عند عودته." : r.reason === "auth" ? "انتهت الجلسة؛ سجّل الدخول من جديد." : "تمت المزامنة (" + r.sent + ")."); }, oops); }
    else if (act === "create-inst") { OSHData.createInstitution(v("osh-inst-name")).then(function (r) { done("تم إنشاء المعهد. رمز انضمام المتدربين: " + r.joinCode); }, oops); }
    else if (act === "join") { OSHData.joinInstitution(v("osh-join-code")).then(function () { done("تم الانضمام إلى المعهد."); }, oops); }
    else if (act === "show-code" || act === "rotate-code") { (act === "show-code" ? OSHData.getJoinCode() : OSHData.rotateJoinCode()).then(function (c) { busy = false; var o = document.getElementById("osh-code-out"); if (o) o.textContent = c; say(act === "rotate-code" ? "تم تجديد الرمز؛ الرمز القديم لم يعد يعمل." : "شارك هذا الرمز مع المتدربين فقط."); }, oops); }
    else if (act === "add-course") { OSHData.createCourse({ title: v("osh-course-title") }).then(function () { done("أُضيفت الدورة كمسودة. انشرها لتظهر للمتدربين."); }, oops); }
    else if (act === "status") { OSHData.setCourseStatus(b.getAttribute("data-id"), b.getAttribute("data-to")).then(function () { done("تم تحديث حالة الدورة."); }, oops); }
    else if (act === "enroll") {
      var uid = b.getAttribute("data-id"), sel = el().querySelector('[data-course-for="' + uid + '"]');
      if (!sel) { busy = false; return; }
      OSHData.enroll(sel.value, uid).then(function () { done("تم تسجيل المتدرب في الدورة."); }, oops);
    } else busy = false;
  }

  function onChange(e) {
    var t = e.target, uid = t.getAttribute && t.getAttribute("data-role-for");
    if (!uid || busy) return;
    busy = true;
    OSHData.setMemberRole(uid, t.value).then(function () { busy = false; say("تم تغيير الدور."); render(); }, function (err) { busy = false; fail(err); render(); });
  }

  document.addEventListener("click", onClick);
  document.addEventListener("change", onChange);
  if (window.OSHData) OSHData.subscribe(function (st) {
    if (!el()) return;
    var p = st.profile, key = (p && p.institution_id) + "|" + (p && p.role);
    if (lastKey !== null && key !== lastKey && !busy) { render(); return; }   // تغيّر معهد المستخدم أو دوره
    var l = document.getElementById("osh-sync-line");
    if (l) { var tmp = document.createElement("div"); tmp.innerHTML = syncLine(); l.replaceWith(tmp.firstChild); }
  });
  window.OSHAccountUI = { render: render };
})();
