// منطق دالة /api/scan: متوافق مع Cloudflare Pages.
import { createHash, timingSafeEqual } from "node:crypto";
import { SYSTEM, USER_TEXT } from "./prompt.mjs";

const MAX_B64 = 6_000_000;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const LEVELS = ["critical", "high", "medium", "low"];
const CONFIDENCE = ["high", "medium", "low"];

const json = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const cut = (v, n) =>
  typeof v === "string" ? v.trim().slice(0, n) : "";

function clean(raw) {
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");

  if (a < 0 || b < a) throw new Error("no json");

  const o = JSON.parse(raw.slice(a, b + 1));
  const hz = Array.isArray(o.hazards) ? o.hazards.slice(0, 8) : [];

  return {
    scene: cut(o.scene, 300),
    hazards: hz
      .map((h) => ({
        term_en: cut(h && h.term_en, 80),
        severity: LEVELS.includes(h && h.severity)
          ? h.severity
          : "medium",
        confidence: CONFIDENCE.includes(h && h.confidence)
          ? h.confidence
          : "medium",
        what_seen: cut(h && h.what_seen, 300),
        question_ar: cut(h && h.question_ar, 300),
      }))
      .filter((h) => h.term_en),
    not_assessable: cut(o.not_assessable, 300),
  };
}

const digest = (v) =>
  createHash("sha256").update(String(v)).digest();

const sameToken = (a, b) =>
  timingSafeEqual(digest(a), digest(b));

export function createHandler(deps = {}) {
  const env = deps.env || {};
  const fetchFn = deps.fetchFn || fetch;

  const loadStore =
    deps.getStore ||
    (async () => {
      throw new Error("quota store missing");
    });

  const MODEL = env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
  const DAILY = Math.max(
    1,
    parseInt(env.DAILY_LIMIT || "10", 10) || 10
  );

  const FAIL_OPEN = env.QUOTA_FAIL_OPEN === "true";

  // وضع التجربة: true يسمح بالتحليل دون رمز اشتراك.
  const TEST_MODE = env.SCAN_TEST_MODE === "true";

  const TIMEOUT_MS = Math.min(
    Math.max(
      parseInt(env.SCAN_TIMEOUT_MS || "24000", 10) || 24000,
      1000
    ),
    55000
  );

  return async (req) => {
    if (req.method !== "POST") {
      return json({ error: "method" }, 405);
    }

    // قراءة بيانات الطلب والتحقق منها.
    let body;

    try {
      body = await req.json();
    } catch {
      return json({ error: "bad_json" }, 400);
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return json({ error: "bad_json" }, 400);
    }

    // 1) التحقق من الاشتراك أو وضع التجربة.
    const tokens = (env.ACCESS_TOKENS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const tokenOk =
      typeof body.token === "string" &&
      tokens.some((t) => sameToken(t, body.token));

    if (!TEST_MODE && (!tokens.length || !tokenOk)) {
      return json({ error: "unauthorized" }, 401);
    }

    // 2) التحقق من الصورة.
    if (
      !TYPES.includes(body.mediaType) ||
      typeof body.image !== "string" ||
      !body.image ||
      body.image.length > MAX_B64
    ) {
      return json({ error: "bad_image" }, 400);
    }

    // 3) الحد اليومي للاستخدام.
    // في وضع التجربة يشترك جميع المستخدمين في عداد واحد.
    const day = new Date().toISOString().slice(0, 10);

    const quotaIdentity = TEST_MODE
      ? "SHARED_SCAN_TEST_MODE"
      : body.token;

    const hash = digest(quotaIdentity)
      .toString("hex")
      .slice(0, 24);

    const key = hash + ":" + day;

    let store = null;
    let used = 0;

    try {
      store = await loadStore("quota");
      used = parseInt((await store.get(key)) || "0", 10) || 0;
    } catch {
      store = null;
    }

    if (!store && !FAIL_OPEN) {
      return json({ error: "quota_unavailable" }, 503);
    }

    if (store && used >= DAILY) {
      return json({ error: "limit" }, 429);
    }

    let reserved = false;

    if (store) {
      try {
        await store.set(key, String(used + 1));
        reserved = true;
      } catch {
        if (!FAIL_OPEN) {
          return json({ error: "quota_unavailable" }, 503);
        }
      }
    }

    const refund = async () => {
      if (reserved) {
        try {
          await store.set(key, String(used));
        } catch {}
      }
    };

    // 4) الاتصال بنموذج Anthropic.
    const ctl = new AbortController();
    const timer = setTimeout(
      () => ctl.abort(),
      TIMEOUT_MS
    );

    let r;

    try {
      r = await fetchFn(
        "https://api.anthropic.com/v1/messages",
        {
          method: "POST",
          signal: ctl.signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": env.ANTHROPIC_API_KEY || "",
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: MODEL,
            max_tokens: 1400,
            system: SYSTEM,
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: body.mediaType,
                      data: body.image,
                    },
                  },
                  {
                    type: "text",
                    text: USER_TEXT,
                  },
                ],
              },
            ],
          }),
        }
      );
    } catch {
      await refund();
      return json({ error: "upstream" }, 502);
    } finally {
      clearTimeout(timer);
    }

    if (!r.ok) {
      await refund();
      return json({ error: "upstream" }, 502);
    }

    // 5) معالجة نتيجة التحليل.
    let out;

    try {
      const data = await r.json();

      const text = (data.content || [])
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");

      out = clean(text);
    } catch {
      await refund();
      return json({ error: "parse" }, 502);
    }

    // لا نخزن الصورة؛ نسجل الاستخدام اليومي فقط.
    return json(out);
  };
}
