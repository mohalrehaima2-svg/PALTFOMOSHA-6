 
/* واجهة «صوّر الموقع» - وضع التجربة دون اشتراك */
(function () {
  var API = "/api/scan";
  var MAXW = 1280;

  var main = document.querySelector("main");
  if (!main || typeof EVERY === "undefined") return;

  var SEV = {
    critical: "حرج",
    high: "مرتفع",
    medium: "متوسط",
    low: "منخفض"
  };

  var CF = {
    high: "ثقة عالية",
    medium: "ثقة متوسطة",
    low: "ثقة منخفضة"
  };

  var NOTE =
    "مساعد للانتباه، لا يغني عن التفتيش الميداني. قد يفوّت النظام مخاطر أو يخطئ في بعضها.";

  var last = "";

  var box = document.createElement("section");
  box.className = "card";

  box.innerHTML =
    '<strong>صوّر الموقع</strong>' +
    '<p class="count" style="margin:4px 0 8px">صوّر منطقة العمل فتظهر المخاطر الظاهرة بمصطلحات القاموس.</p>' +
    '<p class="count">نسخة تجريبية: لا يتطلب التحليل رمز اشتراك.</p>' +
    '<label style="display:block;margin-bottom:8px;font-size:.9rem">' +
    '<input type="checkbox" id="sc-ok" style="width:auto"> ' +
    'أوافق على إرسال الصورة للتحليل، ولا تُحفظ بعد الرد.</label>' +
    '<button type="button" class="more" id="sc-b" style="margin:0">التقاط أو رفع صورة</button>' +
    '<input id="sc-f" type="file" accept="image/*" capture="environment" hidden>' +
    '<div id="sc-st" class="count" role="status"></div>' +
    '<div id="sc-out"></div>';

  main.insertBefore(box, main.firstChild);

  var st = document.getElementById("sc-st");
  var out = document.getElementById("sc-out");

  document.getElementById("sc-b").addEventListener("click", function () {
    document.getElementById("sc-f").click();
  });

  /* تظهر الميزة عند فتح بلاطة «صوّر الموقع» فقط */
  function vis() {
    box.hidden = tab !== "scan";
  }

  if (typeof render === "function") {
    var rr = render;
    render = function () {
      var v = rr.apply(this, arguments);
      vis();
      return v;
    };
  }

  vis();

  function shrink(file) {
    return new Promise(function (ok, no) {
      var img = new Image();
      var u = URL.createObjectURL(file);

      img.onload = function () {
        var s = Math.min(1, MAXW / Math.max(img.width, img.height));
        var c = document.createElement("canvas");

        c.width = Math.round(img.width * s);
        c.height = Math.round(img.height * s);

        c.getContext("2d").drawImage(
          img, 0, 0, c.width, c.height
        );

        URL.revokeObjectURL(u);
        ok(c.toDataURL("image/jpeg", 0.8).split(",")[1]);
      };

      img.onerror = function () {
        URL.revokeObjectURL(u);
        no(new Error("تعذرت قراءة الصورة."));
      };

      img.src = u;
    });
  }

  function key(t) {
    return norm(t)
      .replace(/[^a-z0-9 ]/g, "")
      .replace(/s$/, "")
      .trim();
  }

  /* مطابقة تامة فقط */
  function find(en) {
    var k = key(en);
    var hit = null;

    EVERY.forEach(function (d) {
      if (!hit && key(d.en) == k) hit = d;
    });

    return hit;
  }

  function show(r) {
    var h = "";
    var txt = [];

    if (r.scene) {
      h += "<p>" + esc(r.scene) + "</p>";
    }

    if (!r.hazards.length) {
      h += '<p class="count">لم تظهر مخاطر واضحة في هذه الصورة.</p>';
    }

    r.hazards.forEach(function (z) {
      var d = find(z.term_en);

      var name = d
        ? '<span dir="ltr">' + esc(d.en) + "</span> — " + esc(d.ar[0])
        : '<span dir="ltr">' + esc(z.term_en) +
          '</span> <small>(غير مدرج في القاموس)</small>';

      h +=
        '<div class="item" style="align-items:flex-start">' +
        '<span class="t">' +
        '<span class="ar" style="font-weight:700">' + name + "</span>" +
        '<span class="ar">' + esc(z.what_seen) + "</span>" +
        '<span class="ar"><b>للتحقق:</b> ' + esc(z.question_ar) + "</span>" +
        '<span class="x" style="direction:rtl">الخطورة: ' +
        (SEV[z.severity] || "متوسط") + " · " +
        (CF[z.confidence] || "ثقة متوسطة") +
        "</span></span></div>";

      txt.push(
        (d ? d.en + " — " + d.ar[0] : z.term_en) +
        "\n" + z.what_seen +
        "\nللتحقق: " + z.question_ar
      );
    });

    if (r.not_assessable) {
      h +=
        '<p class="count"><b>لا يمكن الحكم عليه من الصورة:</b> ' +
        esc(r.not_assessable) + "</p>";
    }

    h +=
      '<p class="count">' + NOTE + "</p>" +
      '<button class="more" id="sc-cp" style="margin:0">نسخ التقرير</button>';

    out.innerHTML = h;

    last =
      (r.scene ? r.scene + "\n\n" : "") +
      txt.join("\n\n") +
      "\n\n" + NOTE;

    document.getElementById("sc-cp").onclick = function () {
      copyText(last);
    };
  }

  document.getElementById("sc-f").addEventListener("change", function (e) {
    var f = e.target.files[0];
    e.target.value = "";

    if (!f) return;

    if (navigator.onLine === false) {
      toast("هذه الميزة تحتاج اتصالًا بالإنترنت");
      return;
    }

    if (!document.getElementById("sc-ok").checked) {
      toast("وافق على إرسال الصورة أولًا");
      return;
    }

    if (!/^image\/(jpeg|png|webp)$/i.test(f.type)) {
      toast("يرجى اختيار صورة بصيغة JPEG أو PNG أو WebP");
      return;
    }

    out.innerHTML = "";
    st.textContent = "جارٍ التحليل… قد يستغرق عدة ثوانٍ";

    shrink(f)
      .then(function (b64) {
        return fetch(API, {
          method: "POST",
          headers: {
            "content-type": "application/json"
          },
          body: JSON.stringify({
            mediaType: "image/jpeg",
            image: b64
          })
        });
      })
      .then(function (r) {
        if (r.status == 401) {
          throw new Error("الخادم لا يزال يطلب رمز اشتراك.");
        }

        if (r.status == 429) {
          throw new Error("بلغت الحصة اليومية للتجربة، جرّب غدًا.");
        }

        if (r.status == 503) {
          throw new Error("خدمة عداد الاستخدام غير متاحة حاليًا.");
        }

        if (!r.ok) {
          throw new Error("تعذّر التحليل الآن، أعد المحاولة.");
        }

        return r.json();
      })
      .then(function (j) {
        st.textContent = "";
        show(j);
      })
      .catch(function (x) {
        st.textContent = x.message || "حدث خطأ، أعد المحاولة.";
      });
  });
})();
