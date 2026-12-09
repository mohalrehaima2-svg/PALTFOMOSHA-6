/* الدرع الذكي — طبقة البيانات والمزامنة (Supabase). لا مفاتيح سرية هنا.
   المبدأ: الكتابة تُحفظ أولًا في طابور محلي (localStorage) ثم تُرسل؛ فلا يضيع تقدم أو نتيجة عند انقطاع الإنترنت.
   سياسة التعارض: التقدم "آخر كتابة تغلب" لكل (دورة، عنصر)؛ النتائج تُرسل مرة واحدة بمعرّف ثابت فلا تتكرر ولا تُستبدل. */
(function (root) {
  "use strict";

  var QKEY = "osh_sync_queue_v1";     // الطابور: عناصر بانتظار الإرسال
  var DKEY = "osh_sync_dead_v1";      // عناصر رُفضت نهائيًا (RLS أو بيانات غير صالحة) لتُراجع ولا تعطّل الطابور
  var PKEY = "osh_profile_cache_v1";  // آخر ملف معروف لكل مستخدم (يلزم للكتابة دون إنترنت)

  function create(env) {
    var storage = env.storage;
    var listeners = [];

    function read(key, fallback) { try { var v = storage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }
    function write(key, val) { try { storage.setItem(key, JSON.stringify(val)); return true; } catch (e) { return false; } }
    function emit() { var s = status(); listeners.forEach(function (fn) { try { fn(s); } catch (e) {} }); }
    function sb() { return env.client(); }
    function uid() { return env.getUserId(); }

    function isNetwork(err) {
      if (!err) return false;
      if (err.status === 0) return true;
      return /failed to fetch|networkerror|network request failed|load failed|fetcherror|timeout/i.test(String(err.message || ""));
    }
    function isAuthExpired(err) {
      return !!err && (err.code === "PGRST301" || err.status === 401 || /jwt (expired|invalid)/i.test(String(err.message || "")));
    }

    /* ───── الطابور ───── */
    function allQueue() { return read(QKEY, []); }
    function myQueue() { var u = uid(); return allQueue().filter(function (q) { return q.uid === u; }); }
    function enqueue(item) {
      var q = allQueue();
      if (item.type === "progress" || item.type === "general") {
        q = q.filter(function (x) { return !(x.type === item.type && x.uid === item.uid && x.key === item.key); });
      }
      q.push(item);
      return write(QKEY, q);
    }
    function removeFromQueue(id) { write(QKEY, allQueue().filter(function (x) { return x.id !== id; })); }
    function bury(item, err) {
      removeFromQueue(item.id);
      var d = read(DKEY, []);
      d.push({ item: item, error: String((err && err.message) || err), at: env.now() });
      write(DKEY, d.slice(-50));
    }

    /* ───── الملف المهني ───── */
    function cachedProfile() { var m = read(PKEY, {}); return m[uid()] || null; }
    function cacheProfile(p) { var m = read(PKEY, {}); m[uid()] = p; write(PKEY, m); }

    function refreshProfile() {
      var u = uid();
      if (!u) return Promise.resolve(null);
      return sb().from("profiles").select("user_id,institution_id,full_name,role").eq("user_id", u).maybeSingle().then(function (r) {
        if (r.error) throw r.error;
        if (r.data) cacheProfile(r.data);
        return r.data;
      });
    }

    /* ───── الإرسال ───── */
    var flushing = null;
    function sendOne(item) {
      var p = item.payload;
      if (item.type === "progress") {
        return sb().from("learner_progress").upsert(p, { onConflict: "course_id,learner_user_id,item_key" });
      }
      if (item.type === "general") {
        return sb().from("general_progress").upsert(p, { onConflict: "learner_user_id,item_key" });
      }
      if (item.type === "result") {
        return sb().from("assessment_results").upsert(p, { onConflict: "id", ignoreDuplicates: true });
      }
      return Promise.resolve({ error: { message: "unknown_type" } });
    }

    function flush() {
      if (flushing) return flushing;
      if (!uid() || !env.isOnline()) return Promise.resolve({ sent: 0, left: myQueue().length, reason: !uid() ? "signed_out" : "offline" });
      flushing = (async function () {
        var sent = 0, reason = "";
        var items = myQueue();
        for (var i = 0; i < items.length; i++) {
          var res;
          try { res = await sendOne(items[i]); } catch (e) { res = { error: { message: String(e && e.message || e), status: 0 } }; }
          if (!res.error) { removeFromQueue(items[i].id); sent++; continue; }
          if (isNetwork(res.error)) { reason = "network"; break; }
          if (isAuthExpired(res.error)) { reason = "auth"; break; }
          bury(items[i], res.error);   // رفض نهائي: لا نعيد المحاولة إلى الأبد
        }
        return { sent: sent, left: myQueue().length, reason: reason };
      })().then(function (r) { flushing = null; emit(); return r; }, function (e) { flushing = null; throw e; });
      return flushing;
    }

    function queueAndFlush(item) {
      if (!enqueue(item)) return Promise.resolve({ queued: false, synced: false, error: "storage_full" });
      emit();
      return flush().then(function (r) {
        return { queued: true, synced: !myQueue().some(function (x) { return x.id === item.id; }), left: r.left };
      });
    }

    /* ───── واجهة التقدم والنتائج ───── */
    function saveProgress(courseId, itemKey, progress) {
      var u = uid(), prof = cachedProfile();
      if (!u) return Promise.resolve({ queued: false, synced: false, error: "signed_out" });
      if (!prof || !prof.institution_id) return Promise.resolve({ queued: false, synced: false, error: "no_institution" });
      var payload = { institution_id: prof.institution_id, course_id: courseId, learner_user_id: u, item_key: String(itemKey), progress: progress || {}, updated_at: new Date(env.now()).toISOString() };
      return queueAndFlush({ id: env.uuid(), type: "progress", uid: u, key: courseId + "|" + itemKey, payload: payload, ts: env.now() });
    }

    function saveResult(r) {
      var u = uid(), prof = cachedProfile();
      if (!u) return Promise.resolve({ queued: false, synced: false, error: "signed_out" });
      if (!prof || !prof.institution_id) return Promise.resolve({ queued: false, synced: false, error: "no_institution" });
      var score = Number(r.score), max = Number(r.max);
      if (!(score >= 0) || !(max > 0) || score > max) return Promise.resolve({ queued: false, synced: false, error: "invalid_score" });
      var id = env.uuid();
      var payload = { id: id, institution_id: prof.institution_id, course_id: r.courseId || null, learner_user_id: u, assessment_name: String(r.name || "اختبار").slice(0, 200), score: score, max_score: max, details: r.details || {}, taken_at: new Date(env.now()).toISOString() };
      return queueAndFlush({ id: id, type: "result", uid: u, payload: payload, ts: env.now() });
    }

    /* ───── التقدم العام (لا يتطلب معهدًا ولا دورة؛ يقرؤه صاحبه وحده) ───── */
    var GENERAL_MAX = 150000; // أقل من حد قاعدة البيانات (200000) بهامش
    function saveGeneral(itemKey, progress) {
      var u = uid();
      if (!u) return Promise.resolve({ queued: false, synced: false, error: "signed_out" });
      var key = String(itemKey || "").slice(0, 80);
      if (!key) return Promise.resolve({ queued: false, synced: false, error: "invalid_key" });
      var body = progress && typeof progress === "object" ? progress : {};
      var size; try { size = JSON.stringify(body).length; } catch (e) { size = Infinity; }
      if (!(size <= GENERAL_MAX)) return Promise.resolve({ queued: false, synced: false, error: "too_large" });
      var payload = { learner_user_id: u, item_key: key, progress: body, updated_at: new Date(env.now()).toISOString() };
      return queueAndFlush({ id: env.uuid(), type: "general", uid: u, key: key, payload: payload, ts: env.now() });
    }
    function pullGeneral(itemKey) {
      var u = uid();
      if (!u) return Promise.reject(new Error("signed_out"));
      return sb().from("general_progress").select("item_key,progress,updated_at").eq("learner_user_id", u).eq("item_key", String(itemKey)).maybeSingle().then(function (r) {
        if (r.error) throw r.error;
        return r.data || null;
      });
    }

    /* ───── نتيجة موثّقة: الخادم يحتسب الدرجة من مفاتيح لا يراها العميل (يلزم اتصال) ───── */
    var GRADED_ERR = { assessment_not_configured: "هذا الاختبار غير مفعّل للاعتماد بعد.", not_enrolled: "أنت غير مسجّل في هذه الدورة.", no_institution: "لا يوجد معهد مرتبط بحسابك.", not_authenticated: "سجّل الدخول أولًا.", invalid_answers: "صيغة الإجابات غير صالحة." };
    function submitGraded(assessmentKey, name, courseId, answers) {
      if (!uid()) return Promise.reject(new Error("سجّل الدخول أولًا."));
      if (!env.isOnline()) return Promise.reject(new Error("الاعتماد يتطلب اتصالًا بالإنترنت."));
      return sb().rpc("submit_graded_assessment", { p_id: env.uuid(), p_assessment_key: String(assessmentKey), p_name: String(name || ""), p_course: courseId || null, p_answers: answers || {} }).then(function (r) {
        if (r.error) { var m = String(r.error.message || ""); for (var k in GRADED_ERR) if (m.indexOf(k) >= 0) throw new Error(GRADED_ERR[k]); throw r.error; }
        var row = Array.isArray(r.data) ? r.data[0] : r.data;
        return { id: row.r_id, score: Number(row.r_score), max: Number(row.r_max), verified: true };
      });
    }

    /* ───── قراءة ما يخص المستخدم (للمزامنة بين الأجهزة) ───── */
    function pullMine() {
      var u = uid();
      if (!u) return Promise.reject(new Error("signed_out"));
      return Promise.all([
        sb().from("learner_progress").select("course_id,item_key,progress,updated_at").eq("learner_user_id", u),
        sb().from("assessment_results").select("id,course_id,assessment_name,score,max_score,taken_at").eq("learner_user_id", u).order("taken_at", { ascending: false }).limit(200),
        sb().from("enrollments").select("course_id,status,enrolled_at").eq("learner_user_id", u)
      ]).then(function (rs) {
        for (var i = 0; i < rs.length; i++) if (rs[i].error) throw rs[i].error;
        return { progress: rs[0].data || [], results: rs[1].data || [], enrollments: rs[2].data || [] };
      });
    }

    /* ───── المعهد والدورات ───── */
    function must(r) { if (r.error) { var e = new Error(r.error.message || "request_failed"); e.code = r.error.code; throw e; } return r.data; }
    function rpcErr(e) { var m = String((e && e.message) || ""); var map = { already_in_institution: "حسابك مرتبط بمعهد بالفعل.", invalid_code: "رمز الانضمام غير صحيح.", invalid_name: "اسم المعهد قصير أو غير صالح.", not_authenticated: "سجّل الدخول أولًا.", not_admin: "هذه العملية لمدير المعهد فقط." }; for (var k in map) if (m.indexOf(k) >= 0) return new Error(map[k]); return e; }

    function createInstitution(name) {
      return sb().rpc("create_institution", { p_name: name }).then(function (r) { if (r.error) throw rpcErr(r.error); var row = Array.isArray(r.data) ? r.data[0] : r.data; return refreshProfile().then(function () { return { id: row.new_institution_id, joinCode: row.new_join_code }; }); });
    }
    function joinInstitution(code) {
      return sb().rpc("join_institution", { p_code: String(code || "").trim() }).then(function (r) { if (r.error) throw rpcErr(r.error); return refreshProfile().then(function () { return r.data; }); });
    }
    function getJoinCode() { return sb().rpc("get_join_code").then(function (r) { if (r.error) throw rpcErr(r.error); return r.data; }); }
    function rotateJoinCode() { return sb().rpc("rotate_join_code").then(function (r) { if (r.error) throw rpcErr(r.error); return r.data; }); }
    function myInstitution() { return sb().from("institutions").select("id,name,created_at").limit(1).maybeSingle().then(must); }

    function listCourses() { return sb().from("courses").select("id,title,description,status,created_at").order("created_at", { ascending: false }).then(must); }
    function createCourse(c) {
      var prof = cachedProfile();
      if (!prof || !prof.institution_id) return Promise.reject(new Error("لا يوجد معهد مرتبط بحسابك."));
      var title = String(c.title || "").trim(); if (!title) return Promise.reject(new Error("عنوان الدورة مطلوب."));
      return sb().from("courses").insert({ institution_id: prof.institution_id, title: title, description: c.description || null, status: c.status || "draft", created_by: uid() }).select("id,title,status").single().then(must);
    }
    function setCourseStatus(id, status) { return sb().from("courses").update({ status: status, updated_at: new Date(env.now()).toISOString() }).eq("id", id).select("id,status").single().then(must); }
    function listMembers() { return sb().from("profiles").select("user_id,full_name,role").order("created_at", { ascending: true }).then(must); }
    function setMemberRole(userId, role) {
      if (["trainer", "learner"].indexOf(role) < 0) return Promise.reject(new Error("دور غير مسموح."));
      return sb().from("profiles").update({ role: role, updated_at: new Date(env.now()).toISOString() }).eq("user_id", userId).select("user_id,role").single().then(must);
    }
    function enroll(courseId, learnerId) {
      var prof = cachedProfile();
      return sb().from("enrollments").upsert({ institution_id: prof.institution_id, course_id: courseId, learner_user_id: learnerId }, { onConflict: "course_id,learner_user_id", ignoreDuplicates: true }).then(must);
    }
    function listEnrollments(courseId) { var q = sb().from("enrollments").select("course_id,learner_user_id,status,enrolled_at"); if (courseId) q = q.eq("course_id", courseId); return q.then(must); }

    /* ───── الحالة والاشتراك ───── */
    function status() { return { pending: myQueue().length, dead: read(DKEY, []).length, online: env.isOnline(), profile: cachedProfile() }; }
    function subscribe(fn) { listeners.push(fn); fn(status()); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; }

    return {
      saveProgress: saveProgress, saveResult: saveResult, flush: flush, pullMine: pullMine,
      saveGeneral: saveGeneral, pullGeneral: pullGeneral, submitGraded: submitGraded,
      refreshProfile: refreshProfile, cachedProfile: cachedProfile,
      createInstitution: createInstitution, joinInstitution: joinInstitution, getJoinCode: getJoinCode, rotateJoinCode: rotateJoinCode, myInstitution: myInstitution,
      listCourses: listCourses, createCourse: createCourse, setCourseStatus: setCourseStatus,
      listMembers: listMembers, setMemberRole: setMemberRole, enroll: enroll, listEnrollments: listEnrollments,
      status: status, subscribe: subscribe, queue: myQueue, deadLetters: function () { return read(DKEY, []); },
      _emit: emit
    };
  }

  root.OSHDataFactory = create;

  /* التشغيل داخل المتصفح: يُربط بطبقة الحساب OSHCloud */
  if (root.window && root.OSHCloud) {
    var storage = root.localStorage;
    var data = create({
      storage: storage,
      client: function () { return root.OSHCloud.client(); },
      getUserId: function () { var s = root.OSHCloud.getState().session; return s && s.user ? s.user.id : null; },
      isOnline: function () { return root.navigator ? root.navigator.onLine !== false : true; },
      uuid: function () { return root.crypto && root.crypto.randomUUID ? root.crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); }); },
      now: function () { return Date.now(); }
    });
    root.OSHData = data;
    // تستدعيها شاشات الاختبارات عند الإنهاء؛ لا تفعل شيئًا إن لم يكن المستخدم مسجّلًا في معهد
    root.oshCloudResult = function (name, score, max) { try { data.saveResult({ name: name, score: score, max: max, details: { source: "app" } }).catch(function () {}); } catch (e) {} };
    var lastUid = null;
    root.OSHCloud.subscribe(function (s) {
      var u = s.session && s.session.user ? s.session.user.id : null;
      if (u && u !== lastUid) { lastUid = u; data.refreshProfile().then(function () { return data.flush(); }).then(function () { data._emit(); }).catch(function () { data._emit(); }); }
      if (!u) lastUid = null;
    });
    root.addEventListener("online", function () { data.flush().catch(function () {}); });
  }
})(typeof window !== "undefined" ? window : globalThis);
