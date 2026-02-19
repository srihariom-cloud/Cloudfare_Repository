// Cloudflare Worker — handles all API routes + serves the HTML app
// Deploy at: dash.cloudflare.com → Workers & Pages → Create Worker

const HTML_URL = null; // set to null — worker serves index.html from KV or inline

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ── CORS preflight ───────────────────────────────────────────────────────
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // ── API: /api/status ─────────────────────────────────────────────────────
    if (path === "/api/status") {
      return json({ hasServerKey: !!env.ANTHROPIC_API_KEY });
    }

    // ── API: /api/prices?tickers=SPY,AAPL ───────────────────────────────────
    if (path === "/api/prices") {
      const tickers = (url.searchParams.get("tickers") || "")
        .split(",").map(t => t.trim().toUpperCase()).filter(Boolean).slice(0, 25);
      if (!tickers.length) return json({ error: "No tickers" }, 400);

      const results = {};
      await Promise.allSettled(tickers.map(async sym => {
        for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
          try {
            const r = await fetch(
              `https://${host}/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=10d`,
              { headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" },
                cf: { cacheTtl: 300, cacheEverything: true } }
            );
            if (!r.ok) continue;
            const d = await r.json();
            const q = d?.chart?.result?.[0];
            if (!q) continue;
            const closes  = q.indicators?.quote?.[0]?.close?.filter(Boolean)  || [];
            const volumes = q.indicators?.quote?.[0]?.volume?.filter(Boolean) || [];
            const meta    = q.meta || {};
            const last    = closes.at(-1);
            const prev5   = closes.at(-6) || closes[0];
            const chg5d   = (last && prev5) ? +((( last - prev5) / prev5) * 100).toFixed(2) : null;
            const avgVol  = volumes.length ? Math.round(volumes.reduce((a,b)=>a+b,0)/volumes.length) : null;
            const lastVol = volumes.at(-1);
            const volRatio = (avgVol && lastVol) ? +(lastVol / avgVol).toFixed(2) : null;
            const recentC = closes.slice(-6);
            const atr5 = recentC.length > 1
              ? recentC.slice(1).reduce((s,c,i) => s + Math.abs(c - recentC[i]), 0) / (recentC.length - 1) : 0;
            results[sym] = {
              sym, last: last ? +last.toFixed(2) : null, chg5d, volRatio, avgVol, lastVol,
              atrPct: last && atr5 ? +((atr5/last)*100).toFixed(2) : null,
              high52: meta.fiftyTwoWeekHigh ? +meta.fiftyTwoWeekHigh.toFixed(2) : null,
              low52:  meta.fiftyTwoWeekLow  ? +meta.fiftyTwoWeekLow.toFixed(2)  : null,
              distFrom52h: (last && meta.fiftyTwoWeekHigh)
                ? +(((meta.fiftyTwoWeekHigh-last)/meta.fiftyTwoWeekHigh)*100).toFixed(2) : null,
              distFrom52l: (last && meta.fiftyTwoWeekLow)
                ? +(((last-meta.fiftyTwoWeekLow)/meta.fiftyTwoWeekLow)*100).toFixed(2) : null,
            };
            break; // success — no need to try second host
          } catch (_) {}
        }
      }));

      return json({ results, fetchedAt: new Date().toISOString() });
    }

    // ── API: /api/claude ─────────────────────────────────────────────────────
    if (path === "/api/claude" && request.method === "POST") {
      const apiKey = env.ANTHROPIC_API_KEY || request.headers.get("x-anthropic-key") || "";
      if (!apiKey) return json({ error: "No API key. Set ANTHROPIC_API_KEY in Worker environment variables." }, 401);

      let body;
      try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
      if (body.max_tokens > 1800) body.max_tokens = 1800;

      const resp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify(body),
      });

      const result = await resp.text();
      return new Response(result, {
        status: resp.status,
        headers: { ...corsHeaders(), "Content-Type": "application/json" },
      });
    }

    // ── Serve the HTML app for all other routes ──────────────────────────────
    const html = await env.ASSETS.fetch(request);
    return html;
  }
};

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, x-anthropic-key",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(), "Content-Type": "application/json" },
  });
}
