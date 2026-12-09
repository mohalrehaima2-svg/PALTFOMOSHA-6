// غلاف Netlify رفيع. المنطق كله في lib/scan.mjs (مصدر واحد مشترك مع Cloudflare).
import { createHandler as core } from "../../lib/scan.mjs";

export function createHandler(deps = {}) {
  return core({
    ...deps,
    env: deps.env || process.env,
    getStore:
      deps.getStore ||
      (async (name) => (await import("@netlify/blobs")).getStore(name)),
  });
}

export default (req) => createHandler()(req);

export const config = { path: "/api/scan" };
