
// Cloudflare Pages Function: /api/scan
// يعتمد على Cloudflare Pages وWorkers KV فقط.
import { createHandler } from "../../lib/scan.mjs";

export const kvStore = (kv) => ({
  get: (key) => kv.get(key),
  set: (key, value) =>
    kv.put(key, String(value), { expirationTtl: 172800 }),
});

export async function onRequest({ request, env }) {
  const handler = createHandler({
    env,
    getStore: async () => {
      if (!env.QUOTA) {
        throw new Error("QUOTA binding missing");
      }
      return kvStore(env.QUOTA);
    },
  });

  return handler(request);
}
