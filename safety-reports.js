/* الدرع الذكي — تقارير السلامة السحابية. لا يصدر التقرير قبل مراجعة واعتماد بشريين. */
(function () {
  "use strict";
  if (!window.OSHCloud || !document.getElementById("list") || window.__OSH_SAFETY_REPORTS__) return;
  window.__OSH_SAFETY_REPORTS__ = true;
  var TYPES = [
    ["photo", "تقرير فحص السلامة بالتصوير"], ["routine", "تقرير التفتيش الدوري"],
    ["corrective", "تقرير المخالفات والإجراءات التصحيحية"], ["followup", "تقرير متابعة وإغلاق الملاحظات"],
    ["incident", "تقرير الحوادث وشبه الحوادث"]
  ];
  var LEVELS = [["critical", "حرج"], ["high", "مرتفع"], ["medium", "متوسط"], ["low", "منخفض"]];
  var state = { reports: [], sites: [], sla: [], findings: [], notifications: [], selected: null, analysis: null, busy: false };
  var esc = function (v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]; }); };
  var cloud = function () { return window.OSHCloud.client(); };
  var profile = function () { return window.OSHData && window.OSHData.cachedProfile ? window.OSHData.cachedProfile() : null; };
  var session = function () { var s = window.OSHCloud.getState().session; return s && s.user ? s.user : null; };
  var role = function () { var p = profile() || {}; return p.role === "institution_admin" ? "safety_manager" : (p.safety_role || "inspector"); };
  var roleName = function (r) { return ({inspector:"المفتش",safety_supervisor:"مشرف السلامة",safety_manager:"مدير السلامة",facility_manager:"مدير المنشأة",trainee:"المتدرب"})[r] || r; };
  var canCreate = function () { return ["inspector","safety_supervisor","safety_manager"].indexOf(role()) >= 0; };
  var canReview = function () { return ["safety_supervisor","safety_manager"].indexOf(role()) >= 0; };
  var canApprove = function () { return ["safety_manager","facility_manager"].indexOf(role()) >= 0; };
  function toast(m) { if (typeof window.toast === "function") window.toast(m); else alert(m); }
  function typeName(k) { var x = TYPES.find(function (v) { return v[0] === k; }); return x ? x[1] : k; }
  function levelName(k) { var x = LEVELS.find(function (v) { return v[0] === k; }); return x ? x[1] : k; }
  function dt(v) { try { return new Date(v).toLocaleString("ar-SA"); } catch (_) { return v || "—"; } }
  function statusName(v) { return ({draft:"مسودة",submitted:"بانتظار المراجعة",returned:"معاد للتعديل",reviewed:"بانتظار الاعتماد النهائي",approved:"معتمد",closed:"مغلق"})[v] || v; }
  function getInstitutionId() { var p = profile(); return p && p.institution_id; }
  function ensureAccess() {
    if (!session()) throw new Error("يجب تسجيل الدخول من زر الحساب السحابي أولاً.");
    if (!getInstitutionId()) throw new Error("اربط حسابك بمنشأة من بوابة المؤسسات أولاً.");
    return getInstitutionId();
  }
  function load() {
    var iid = ensureAccess();
    return Promise.all([
      cloud().from("safety_reports").select("id,report_no,report_type,status,inspection_at,site_id,exact_location,summary,created_at,created_by").eq("institution_id", iid).order("created_at", {ascending:false}).limit(150),
      cloud().from("safety_sites").select("id,name,level,parent_id").eq("institution_id", iid).order("name"),
      cloud().from("safety_sla_rules").select("severity,response_hours").eq("institution_id", iid),
      cloud().from("safety_notifications").select("id,title,body,created_at,read_at").eq("user_id", session().id).order("created_at",{ascending:false}).limit(15),
      cloud().from("safety_findings").select("id,report_id,severity,status,due_at").eq("institution_id",iid)
    ]).then(function (r) { for(var i=0;i<r.length;i++)if(r[i].error)throw r[i].error; state.reports = r[0].data || []; state.sites = r[1].data || []; state.sla=r[2].data||[]; state.notifications=r[3].data||[]; state.findings=r[4].data||[]; });
  }
  function siteOptions() { return '<option value="">اختر المنشأة / الموقع</option>' + state.sites.map(function (s) { return '<option value="'+esc(s.id)+'">'+esc(s.name)+' — '+esc(s.level)+'</option>'; }).join(""); }
  function shell(inner) { var el=document.getElementById("list"); el.innerHTML='<section class="sr-wrap"><div class="sr-head"><div><div class="sr-kicker">OSH VITALITY · SAFETY REPORTS</div><h2>تقارير السلامة</h2><p>إنشاء التقارير ومراجعتها وأرشفتها سحابياً</p></div><button class="sr-back" data-sr-action="home">الرئيسية</button></div>'+inner+'</section>'; }
  function home() {
    var counts={total:state.reports.length,open:0,late:0,closed:0};
    state.reports.forEach(function(r){ if(r.status==="closed"||r.status==="approved")counts.closed++; else counts.open++; });
    counts.late=state.findings.filter(function(f){return f.due_at&&new Date(f.due_at).getTime()<Date.now()&&["resolved","verified","closed"].indexOf(f.status)<0;}).length;
    var h='<div class="sr-stats"><div><b>'+counts.total+'</b><span>إجمالي التقارير</span></div><div><b>'+counts.open+'</b><span>قيد المعالجة</span></div><div><b>'+counts.late+'</b><span>ملاحظات متأخرة</span></div><div><b>'+counts.closed+'</b><span>معتمد / مغلق</span></div></div>';
    h+='<div class="sr-actions"><button class="sr-primary" data-sr-action="new">＋ إنشاء تقرير جديد</button><button class="sr-secondary" data-sr-action="sites">إدارة المواقع</button></div>';
    h+='<div class="sr-panel"><div class="sr-detail-head"><h3>أرشيف التقارير</h3><div><button class="sr-secondary" data-sr-action="csv">تصدير Excel</button><button class="sr-secondary" data-sr-action="share">مشاركة إلكترونية</button></div></div><div class="sr-filter"><input id="sr-search" placeholder="ابحث برقم التقرير أو الموقع" aria-label="بحث في التقارير"><select id="sr-filter"><option value="">كل الحالات</option>'+[["submitted","بانتظار المراجعة"],["returned","معاد للتعديل"],["reviewed","بانتظار الاعتماد"],["approved","معتمد"],["closed","مغلق"],["draft","مسودة"]].map(function(x){return '<option value="'+x[0]+'">'+x[1]+'</option>';}).join("")+'</select></div><div id="sr-list">'+reportRows(state.reports)+'</div></div>';
    h+='<div class="sr-panel"><h3>التنبيهات داخل المنصة ('+state.notifications.filter(function(n){return !n.read_at;}).length+')</h3>'+(state.notifications.length?state.notifications.map(function(n){return '<div class="sr-notice"><b>'+esc(n.title)+'</b><p>'+esc(n.body)+'</p><small>'+dt(n.created_at)+'</small></div>';}).join(""):'<p class="sr-muted">لا توجد تنبيهات جديدة.</p>')+'</div>';
    h+='<div class="sr-panel"><h3>ملخص مستويات الخطورة</h3><div class="sr-risk">'+LEVELS.map(function(l){var n=state.findings.filter(function(f){return f.severity===l[0];}).length;return '<div><span class="sev sev-'+l[0]+'">'+l[1]+'</span><b>'+n+'</b></div>';}).join("")+'</div><p class="sr-muted">تُحدّث المؤشرات التفصيلية بعد تحميل بيانات الملاحظات. لا تُعرض تقديرات غير مستندة إلى سجلات.</p></div>';
    shell(h);
    document.getElementById("sr-search").addEventListener("input",filterRows);
    document.getElementById("sr-filter").addEventListener("change",filterRows);
  }
  function reportRows(rows) {
    if(!rows.length)return '<div class="sr-empty">لا توجد تقارير محفوظة بعد.</div>';
    return rows.map(function(r){return '<button class="sr-report-row" data-sr-open="'+esc(r.id)+'"><span class="sr-report-icon">▤</span><span class="sr-report-main"><b>'+esc(r.report_no||"تقرير جديد")+' · '+esc(typeName(r.report_type))+'</b><small>'+esc(r.exact_location||"لم يحدد الموقع")+' · '+dt(r.inspection_at)+'</small></span><span class="sr-status st-'+esc(r.status)+'">'+statusName(r.status)+'</span></button>';}).join("");
  }
  function filterRows(){var q=(document.getElementById("sr-search").value||"").toLowerCase(),f=document.getElementById("sr-filter").value;var rows=state.reports.filter(function(r){return(!f||r.status===f)&&(!q||((r.report_no||"")+" "+(r.exact_location||"")).toLowerCase().indexOf(q)>=0);});document.getElementById("sr-list").innerHTML=reportRows(rows);}
  function newForm() {
    if(!canCreate()) { shell('<div class="sr-empty">ليس لديك صلاحية إنشاء تقارير. دورك الحالي: '+esc(roleName(role()))+'</div>'); return; }
    var h='<div class="sr-panel"><h3>بيانات التقرير</h3><form id="sr-form"><div class="sr-grid">'+
      field("نوع التقرير",'<select name="report_type" required>'+TYPES.map(function(t){return '<option value="'+t[0]+'">'+t[1]+'</option>';}).join("")+'</select>')+
      field("المنشأة / الفرع / المبنى / القسم",'<select name="site_id">'+siteOptions()+'</select>')+
      field("تاريخ ووقت التفتيش",'<input name="inspection_at" type="datetime-local" value="'+new Date().toISOString().slice(0,16)+'" required>')+
      field("الموقع التفصيلي",'<input name="exact_location" placeholder="مثال: مبنى الإنتاج، الطابق الثاني">')+
      field("النشاط محل التفتيش",'<input name="activity" placeholder="وصف النشاط">')+
      field("ملخص التقرير",'<textarea name="summary" rows="3" placeholder="ملخص الملاحظات والنتائج"></textarea>')+
      field("عنوان المخالفة / الملاحظة",'<input name="finding_title" required placeholder="وصف مختصر للمخالفة">')+
      field("وصف ما تم رصده",'<textarea name="finding_description" rows="3" required></textarea>')+
      field("مستوى الخطورة",'<select name="severity">'+LEVELS.map(function(l){return '<option value="'+l[0]+'">'+l[1]+'</option>';}).join("")+'</select>')+
      field("الإجراء التصحيحي المقترح",'<textarea name="corrective_action" rows="3" placeholder="الإجراء المطلوب لمعالجة الخطر"></textarea>')+
      field("الموقع المسؤول / القسم",'<input name="responsible_label" placeholder="اسم المسؤول أو القسم">')+
      field("صور الملاحظة (يمكن اختيار عدة صور)",'<input name="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple><small class="sr-muted">ترفع الصور إلى مساحة التخزين الخاصة بالمنشأة.</small>')+
      '</div><div class="sr-consent"><label><input type="checkbox" name="ai_consent"> أوافق على إرسال الصور المحددة إلى مزود الذكاء الاصطناعي السحابي للتحليل. لن تُرسل الصور للتحليل دون موافقتي.</label></div><div id="sr-ai-result" class="sr-ai-result" hidden></div><div class="sr-form-actions"><button type="button" class="sr-secondary" data-sr-action="analyze">تحليل الصورة بالذكاء الاصطناعي</button><button type="submit" class="sr-primary">حفظ وإرسال للمراجعة</button><button type="button" class="sr-secondary" data-sr-action="cancel">إلغاء</button></div><p class="sr-muted">نتيجة الذكاء الاصطناعي اقتراح أولي فقط؛ يجب على المفتش التحقق منها ميدانياً قبل حفظها واعتماد التقرير.</p></form></div>';
    shell(h);
    document.getElementById("sr-form").addEventListener("submit",saveReport);
  }
  function field(label,control){return '<label class="sr-field"><span>'+label+'</span>'+control+'</label>';}
  function resizeImage(file){return new Promise(function(resolve,reject){var u=URL.createObjectURL(file),im=new Image();im.onload=function(){var s=Math.min(1,1280/Math.max(im.width,im.height)),c=document.createElement("canvas");c.width=Math.round(im.width*s);c.height=Math.round(im.height*s);c.getContext("2d").drawImage(im,0,0,c.width,c.height);URL.revokeObjectURL(u);resolve(c.toDataURL("image/jpeg",.82).split(",")[1]);};im.onerror=function(){URL.revokeObjectURL(u);reject(new Error("تعذر قراءة الصورة"));};im.src=u;});}
  function analyze(){var f=document.getElementById("sr-form"),files=f&&f.elements.photos.files;if(!files||!files.length){toast("اختر صورة أولاً");return;}if(!f.elements.ai_consent.checked){toast("يجب الموافقة على إرسال الصورة للتحليل");return;}if(!navigator.onLine){toast("تحليل الصور يتطلب اتصالاً بالإنترنت");return;}var token="";try{token=localStorage.getItem("osh_scan_token")||"";}catch(_){}if(!token)token=(prompt("أدخل رمز تفعيل خدمة تحليل الصور")||"").trim();if(!token)return;try{localStorage.setItem("osh_scan_token",token);}catch(_){}
    var out=document.getElementById("sr-ai-result");out.hidden=false;out.textContent="جارٍ تحليل الصورة الأولى…";
    resizeImage(files[0]).then(function(image){return fetch("/api/scan",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:token,mediaType:"image/jpeg",image:image})});}).then(function(r){if(!r.ok)throw new Error(r.status===401?"رمز التحليل غير صحيح":r.status===429?"تم بلوغ الحد اليومي للتحليل":"تعذر تحليل الصورة");return r.json();}).then(function(j){state.analysis=j;var first=(j.hazards||[])[0];if(first){f.elements.finding_title.value="ملاحظة مرصودة: "+first.term_en;f.elements.finding_description.value=first.what_seen||"";f.elements.severity.value=({critical:"critical",high:"high",medium:"medium",low:"low"})[first.severity]||first.severity;}
      out.innerHTML='<b>اقتراح الذكاء الاصطناعي:</b> '+(j.hazards||[]).map(function(z){return '<p><span class="sev sev-'+esc(z.severity)+'">'+levelName(z.severity)+'</span> '+esc(z.term_en)+' — '+esc(z.what_seen)+'<br><small>للتحقق: '+esc(z.question_ar)+'</small></p>';}).join("")+(j.not_assessable?'<p>'+esc(j.not_assessable)+'</p>':"")+'<p class="sr-muted">راجع الاقتراحات وعدّلها قبل الحفظ. لا يعتمد النظام على تحليل الصورة وحده.</p>';}).catch(function(e){out.textContent=e.message||"حدث خطأ أثناء التحليل";});
  }
  function saveReport(e){e.preventDefault();if(state.busy)return;var iid;try{iid=ensureAccess();}catch(err){toast(err.message);return;}var f=e.target,fd=new FormData(f),uid=session().id,files=Array.from(f.elements.photos.files||[]);state.busy=true;var btn=f.querySelector('[type="submit"]');btn.disabled=true;btn.textContent="جارٍ الحفظ…";
    var payload={institution_id:iid,site_id:fd.get("site_id")||null,report_type:fd.get("report_type"),status:"draft",inspection_at:new Date(fd.get("inspection_at")).toISOString(),activity:fd.get("activity"),exact_location:fd.get("exact_location"),summary:fd.get("summary"),created_by:uid};
    cloud().from("safety_reports").insert(payload).select("id,report_no").single().then(function(r){if(r.error)throw r.error;var report=r.data;
      return cloud().from("safety_findings").insert({institution_id:iid,report_id:report.id,title:fd.get("finding_title"),description:fd.get("finding_description"),severity:fd.get("severity"),corrective_action:fd.get("corrective_action"),responsible_label:fd.get("responsible_label"),status:"open",ai_suggestion:state.analysis||{}}).select("id").single().then(function(x){if(x.error)throw x.error;return {report:report,finding:x.data};});
    }).then(function(x){return files.reduce(function(p,file,index){return p.then(function(){var path=iid+"/"+x.report.id+"/"+x.finding.id+"/"+Date.now()+"-"+index+"."+(file.type==="image/png"?"png":file.type==="image/webp"?"webp":"jpg");return cloud().storage.from("safety-evidence").upload(path,file,{contentType:file.type,upsert:false}).then(function(u){if(u.error)throw u.error;return cloud().from("safety_report_photos").insert({institution_id:iid,report_id:x.report.id,finding_id:x.finding.id,storage_path:path,caption:file.name,uploaded_by:uid}).then(function(z){if(z.error)throw z.error;});});});},Promise.resolve()).then(function(){return x;});
    }).then(function(x){return cloud().from("safety_reports").update({status:"submitted"}).eq("id",x.report.id).select("id").single().then(function(r){if(r.error)throw r.error;return x;});
    }).then(function(x){toast("تم حفظ التقرير وإرساله للمراجعة");state.analysis=null;return load().then(home);}).catch(function(err){console.error(err);toast("تعذر حفظ التقرير: "+(err.message||"خطأ غير معروف"));}).finally(function(){state.busy=false;});
  }
  function openReport(id){var iid=ensureAccess();Promise.all([cloud().from("safety_reports").select("*").eq("id",id).eq("institution_id",iid).single(),cloud().from("safety_findings").select("*").eq("report_id",id),cloud().from("safety_approvals").select("*").eq("report_id",id).order("created_at")]).then(function(r){if(r[0].error)throw r[0].error;if(r[1].error)throw r[1].error;if(r[2].error)throw r[2].error;var report=r[0].data,findings=r[1].data||[],approvals=r[2].data||[];state.selected=report;var h='<div class="sr-panel"><div class="sr-detail-head"><div><h3>'+esc(report.report_no||"تقرير السلامة")+'</h3><span class="sr-status st-'+esc(report.status)+'">'+statusName(report.status)+'</span></div><button class="sr-secondary" data-sr-action="back">عودة للأرشيف</button></div><p><b>النوع:</b> '+esc(typeName(report.report_type))+'</p><p><b>تاريخ التفتيش:</b> '+dt(report.inspection_at)+'</p><p><b>الموقع:</b> '+esc(report.exact_location||"—")+'</p><p><b>النشاط:</b> '+esc(report.activity||"—")+'</p><p><b>الملخص:</b> '+esc(report.summary||"—")+'</p><h3>المخالفات والملاحظات</h3>';
      findings.forEach(function(z){h+='<article class="sr-finding"><b>'+esc(z.title)+'</b> <span class="sev sev-'+esc(z.severity)+'">'+levelName(z.severity)+'</span><p>'+esc(z.description)+'</p><p><b>الإجراء التصحيحي:</b> '+esc(z.corrective_action||"—")+'</p><p><b>الموعد:</b> '+(z.due_at?dt(z.due_at):"يحدد بعد إعداد مدد الخطورة")+' · <b>الحالة:</b> '+esc(z.status)+'</p></article>';});
      h+='<h3>سجل المراجعة والاعتماد</h3><div class="sr-timeline">'+approvals.map(function(a){return '<p>● '+esc(a.action_label)+' — '+esc(roleName(a.actor_role))+' — '+dt(a.created_at)+'</p>';}).join("")+'</div><div class="sr-form-actions">';
      if(report.status==="submitted"&&canReview())h+='<button class="sr-primary" data-sr-transition="reviewed" data-sr-id="'+id+'">اعتماد المراجعة</button><button class="sr-secondary" data-sr-transition="returned" data-sr-id="'+id+'">إعادة للمفتش</button>';
      if(report.status==="reviewed"&&canApprove())h+='<button class="sr-primary" data-sr-transition="approved" data-sr-id="'+id+'">الاعتماد النهائي</button>';
      if(report.status==="approved"&&canApprove())h+='<button class="sr-primary" data-sr-transition="closed" data-sr-id="'+id+'">إغلاق التقرير</button>';
      h+='<button class="sr-secondary" data-sr-export="'+id+'">طباعة / PDF</button></div></div>';shell(h);
    }).catch(function(e){toast("تعذر فتح التقرير: "+e.message);});
  }
  function transition(id,status){var labels={reviewed:"مراجعة واعتماد أولي",returned:"إعادة للتعديل",approved:"اعتماد نهائي",closed:"إغلاق التقرير",submitted:"إعادة الإرسال للمراجعة"};var note="";if(status==="returned")note=prompt("اذكر سبب إعادة التقرير للتعديل:")||"";if(status==="returned"&&!note){toast("سبب الإعادة مطلوب");return;}
    cloud().from("safety_reports").update({status:status,review_note:note||null,updated_at:new Date().toISOString()}).eq("id",id).select("id").single().then(function(r){if(r.error)throw r.error;toast("تم تحديث حالة التقرير");return load().then(function(){openReport(id);});}).catch(function(e){toast("تعذر تنفيذ الإجراء: "+e.message);});
  }
  function sitesView(){
    var h='<div class="sr-panel"><h3>هيكل المواقع</h3><p class="sr-muted">تُسجل المواقع ضمن مستويات المنشأة والفرع والمبنى والقسم.</p><form id="sr-site-form" class="sr-grid">'+field("اسم الموقع",'<input name="name" required>')+field("المستوى",'<select name="level"><option value="facility">المنشأة</option><option value="branch">الفرع</option><option value="building">المبنى / المنطقة</option><option value="department">القسم / الإدارة</option></select>')+field("يتبع الموقع",'<select name="parent_id">'+siteOptions()+'</select>')+'<button class="sr-primary" type="submit">إضافة موقع</button></form><div>'+state.sites.map(function(s){return '<p class="sr-site-row">'+esc(s.name)+' <small>'+esc(s.level)+'</small></p>';}).join("")+'</div></div>';
    h+='<div class="sr-panel"><h3>مدد المعالجة حسب الخطورة</h3><p class="sr-muted">أدخل عدد الساعات لكل مستوى. لن يُنشئ النظام موعداً تلقائياً قبل ضبط المدد من مدير السلامة.</p><form id="sr-sla-form" class="sr-grid">'+LEVELS.map(function(l){var x=state.sla.find(function(v){return v.severity===l[0];});return field(l[1]+' (بالساعات)','<input type="number" min="1" step="1" name="'+l[0]+'" value="'+(x&&x.response_hours||'')+'" placeholder="أدخل المدة">');}).join('')+'<button class="sr-primary" type="submit">حفظ مدد المعالجة</button></form></div>';
    shell(h);
    document.getElementById("sr-site-form").addEventListener("submit",function(e){e.preventDefault();if(!["safety_manager","facility_manager"].includes(role())){toast("هذه الصلاحية لمدير السلامة أو المنشأة");return;}var d=new FormData(e.target);cloud().from("safety_sites").insert({institution_id:getInstitutionId(),name:d.get("name"),level:d.get("level"),parent_id:d.get("parent_id")||null}).then(function(r){if(r.error)throw r.error;return load().then(sitesView);}).catch(function(x){toast(x.message);});});
    document.getElementById("sr-sla-form").addEventListener("submit",function(e){e.preventDefault();if(role()!=="safety_manager"&&role()!=="facility_manager"){toast("تعديل المدد من صلاحية مدير السلامة أو المنشأة");return;}var d=new FormData(e.target),rows=LEVELS.map(function(l){return {institution_id:getInstitutionId(),severity:l[0],response_hours:Number(d.get(l[0]))||null,updated_by:session().id,updated_at:new Date().toISOString()};}).filter(function(x){return x.response_hours;});if(!rows.length){toast("أدخل مدة واحدة على الأقل");return;}cloud().from("safety_sla_rules").upsert(rows,{onConflict:"institution_id,severity"}).then(function(r){if(r.error)throw r.error;toast("تم حفظ مدد المعالجة");return load().then(sitesView);}).catch(function(x){toast(x.message);});});
  }
  function exportReport(id){Promise.all([openReportData(id),cloud().from("safety_findings").select("title,description,severity,corrective_action,due_at,status").eq("report_id",id)]).then(function(rs){var r=rs[0],findings=rs[1].data||[];var txt=["تقرير السلامة "+(r.report_no||""),"النوع: "+typeName(r.report_type),"الحالة: "+statusName(r.status),"تاريخ التفتيش: "+dt(r.inspection_at),"الموقع: "+(r.exact_location||""),"الملخص: "+(r.summary||""),"الملاحظات:",findings.map(function(f){return f.title+" — "+levelName(f.severity)+" — "+f.description+" — "+f.corrective_action+" — "+(f.due_at||"");}).join("\n")].join("\n");var w=window.open("","_blank");if(!w){toast("اسمح بالنوافذ المنبثقة للطباعة");return;}w.document.write('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>تقرير السلامة</title><style>body{font:16px Arial;padding:30px}h1{color:#0A2A6B}pre{white-space:pre-wrap}</style><h1>الدرع الذكي — تقرير السلامة</h1><pre>'+esc(txt)+'</pre><button onclick="print()">طباعة / حفظ PDF</button></html>');w.document.close();});}
  function exportCSV(){var rows=[["رقم التقرير","النوع","الحالة","تاريخ التفتيش","الموقع","الملخص"]].concat(state.reports.map(function(r){return [r.report_no||"",typeName(r.report_type),statusName(r.status),dt(r.inspection_at),r.exact_location||"",r.summary||""]; }));var csv="\ufeff"+rows.map(function(r){return r.map(function(v){return '"'+String(v==null?"":v).replace(/"/g,'""')+'"';}).join(",");}).join("\r\n");var url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"})),a=document.createElement("a");a.href=url;a.download="safety-reports.csv";a.click();URL.revokeObjectURL(url);}
  function shareReports(){var txt="تقارير السلامة — الدرع الذكي\n"+state.reports.slice(0,20).map(function(r){return (r.report_no||"تقرير")+" | "+typeName(r.report_type)+" | "+statusName(r.status);}).join("\n");if(navigator.share)navigator.share({title:"تقارير السلامة",text:txt}).catch(function(){});else if(navigator.clipboard)navigator.clipboard.writeText(txt).then(function(){toast("تم نسخ ملخص التقارير للمشاركة");});else toast("المشاركة غير مدعومة في هذا المتصفح");}
  function openReportData(id){return cloud().from("safety_reports").select("*").eq("id",id).single().then(function(r){if(r.error)throw r.error;return r.data;});}
  function show(){load().then(home).catch(function(e){shell('<div class="sr-empty">'+esc(e.message||"تعذر تحميل تقارير السلامة")+'<p>تحقق من تسجيل الدخول وتشغيل ملف التهيئة SQL المرفق.</p></div>');});}
  function reportTile(){return '<button class="tile t-blue" data-go="reports"><svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v5h4M9 12h7M9 16h7"/></svg>تقارير السلامة<small class="en">Safety Reports</small></button>';}
  var oldHome=window.homeView; if(typeof oldHome==="function")window.homeView=function(){return oldHome()+reportTile();};
  if(Array.isArray(window.NAVI)&&!window.NAVI.some(function(n){return n[0]==="reports";}))window.NAVI.push(["reports","تقارير السلامة",'<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v5h4M9 12h7M9 16h7"/></svg>']);
  if(Array.isArray(window.HV))window.HV.push("reports");
  var oldNav=window.nav;if(typeof oldNav==="function")window.nav=function(){oldNav();var b=document.querySelector('#nav [data-n="reports"]');if(b)b.setAttribute("aria-pressed",window.tab==="reports");};
  var oldRender=window.render; if(typeof oldRender==="function")window.render=function(){if(window.tab==="reports"){var c=document.getElementById("count");if(c)c.textContent="";show();return;}return oldRender.apply(this,arguments);};
  if(typeof window.nav==="function")window.nav();
  document.addEventListener("click",function(e){var b=e.target.closest&&e.target.closest("[data-sr-action],[data-sr-open],[data-sr-transition],[data-sr-export]");if(!b)return;
    if(b.dataset.srOpen){openReport(b.dataset.srOpen);return;}if(b.dataset.srTransition){transition(b.dataset.srId,b.dataset.srTransition);return;}if(b.dataset.srExport){exportReport(b.dataset.srExport);return;}
    var a=b.dataset.srAction;if(a==="new")newForm();else if(a==="sites")sitesView();else if(a==="cancel"||a==="back")home();else if(a==="home"){if(typeof window.goHome==="function")window.goHome();else{window.tab="home";window.render();}}else if(a==="analyze")analyze();else if(a==="csv")exportCSV();else if(a==="share")shareReports();
  });
  var originalGo=window.goHome;if(typeof originalGo==="function")window.goHome=function(){originalGo();};
  // عند العودة إلى التقارير من شريط التنقل، حمّل السجلات مع بيانات الجلسة الحديثة.
  if(window.OSHCloud.subscribe)window.OSHCloud.subscribe(function(s){if(s.session&&window.tab==="reports")show();});
})();
