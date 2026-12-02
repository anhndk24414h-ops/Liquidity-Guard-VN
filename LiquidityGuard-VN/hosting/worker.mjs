const CAPTURE_PATH = "/api/ssi/capture";
const MARKET_CAPTURE_PATH = "/api/market/capture";
const JSON_TYPE = "application/json; charset=utf-8";
const BOARDS = new Set(["HOSE", "HNX", "UPCOM"]);

function error(status, code) {
  return new Response(JSON.stringify({ error: code }), {
    status, headers: { "Content-Type": JSON_TYPE, "Cache-Control": "no-store" },
  });
}

async function readSelection(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 512) {
      void reader.cancel().catch(() => {});
      return null;
    }
    body += decoder.decode(value, { stream: true });
  }
  const { exchange, symbol, day } = JSON.parse(body + decoder.decode());
  if (!BOARDS.has(exchange) || typeof symbol !== "string" || !/^[A-Z0-9]{1,12}$/.test(symbol)
      || typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== day) return null;
  return { exchange, symbol, day };
}

async function relayCapture(request, env, siteOrigin, upstreamFetch) {
  if (request.method !== "POST") return error(405, "METHOD_NOT_ALLOWED");
  if (request.headers.get("Origin") !== siteOrigin) return error(403, "SITE_ORIGIN_REQUIRED");
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
    return error(415, "INVALID_CONTENT_TYPE");
  }
  let selection;
  try { selection = await readSelection(request); }
  catch { return error(400, "INVALID_INSTRUMENT"); }
  if (!selection) return error(400, "INVALID_INSTRUMENT");

  let backend;
  try {
    backend = new URL(env.SSI_BACKEND_ORIGIN);
    if (backend.protocol !== "https:" || backend.username || backend.password ||
        backend.pathname !== "/" || backend.search || backend.hash || backend.origin === siteOrigin ||
        typeof env.SSI_BACKEND_TOKEN !== "string" || !env.SSI_BACKEND_TOKEN) {
      return error(503, "SSI_BACKEND_UNAVAILABLE");
    }
  } catch { return error(503, "SSI_BACKEND_UNAVAILABLE"); }

  const signal = AbortSignal.timeout(54_000);
  try {
    const reply = await upstreamFetch(new URL(CAPTURE_PATH, backend), {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "Content-Type": JSON_TYPE, Authorization: `Bearer ${env.SSI_BACKEND_TOKEN}` },
      body: JSON.stringify(selection),
    });
    if ([401, 403].includes(reply.status) || !reply.headers.get("Content-Type")?.includes("application/json")) {
      return error(502, "SSI_BACKEND_UNAVAILABLE");
    }
    return new Response(reply.body, {
      status: reply.status, headers: { "Content-Type": JSON_TYPE, "Cache-Control": "no-store" },
    });
  } catch {
    return signal.aborted ? error(504, "SSI_CAPTURE_TIMEOUT") : error(502, "SSI_BACKEND_UNAVAILABLE");
  }
}

export function createSite(assets, upstreamFetch = fetch) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      if ([CAPTURE_PATH, MARKET_CAPTURE_PATH].includes(url.pathname)) {
        return relayCapture(request, env, url.origin, upstreamFetch);
      }
      if (!["GET", "HEAD"].includes(request.method)) return error(405, "METHOD_NOT_ALLOWED");
      const file = url.pathname === "/" ? "/index.html" : url.pathname;
      const asset = Object.hasOwn(assets, file) ? assets[file] : null;
      if (!asset) return error(404, "NOT_FOUND");
      const [mime, content, binary] = asset;
      const body = request.method === "HEAD" ? null : binary ? Uint8Array.from(atob(content), c => c.charCodeAt(0)) : content;
      return new Response(body, {
        headers: {
          "Content-Type": mime,
          "Cache-Control": /^\?v=[a-f0-9]+$/.test(url.search) ? "public, max-age=31536000, immutable" : "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  };
}
