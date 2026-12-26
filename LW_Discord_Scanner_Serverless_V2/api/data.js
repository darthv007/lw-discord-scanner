import { readFile } from "node:fs/promises";

const DEFAULT_REPO = "darthv007/lw-discord-scanner";
const DEFAULT_BRANCH = "main";
const DEFAULT_DATA_ROOT = "LW_Discord_Scanner_Serverless_V2/data";

const cache = globalThis.__lwDataCache || (globalThis.__lwDataCache = new Map());

function cleanPath(value) {
  const p = String(value || "").replace(/^\/+/, "");
  if (!p || p.includes("..") || p.includes("\\") || p.includes("?") || p.includes("#")) return null;
  if (!/^(servers\.json|servers\/[0-9]+\/(manifest|players|resources|squads|tasks|trucks)\.json)$/.test(p)) return null;
  return p;
}

function json(res, status, body, cacheControl = "no-store") {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  if (req.method !== "GET") return json(res, 405, { error: "Method not allowed" });

  const path = cleanPath(req.query?.path);
  if (!path) return json(res, 400, { error: "Invalid data path" });

  const repo = process.env.LW_DATA_REPO || DEFAULT_REPO;
  const branch = process.env.LW_DATA_BRANCH || DEFAULT_BRANCH;
  const root = process.env.LW_DATA_ROOT || DEFAULT_DATA_ROOT;
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${branch}/${root}/${path}`;
  const key = rawUrl;

  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.time < 30000) {
    return json(res, 200, hit.data, "public, s-maxage=30, stale-while-revalidate=300");
  }

  try {
    const upstream = await fetch(rawUrl, {
      headers: { "Accept": "application/json", "User-Agent": "LW-Scanner-Vercel-Proxy" },
      cache: "no-store"
    });

    if (!upstream.ok) {
      const message = await upstream.text();
      return json(res, upstream.status, { error: `GitHub data request failed: ${upstream.status}`, detail: message.slice(0, 500) });
    }

    const data = await upstream.json();
    cache.set(key, { time: now, data });
    return json(res, 200, data, "public, s-maxage=30, stale-while-revalidate=300");
  } catch (error) {
    return json(res, 502, { error: "Scanner data proxy failed", detail: String(error?.message || error) });
  }
}
