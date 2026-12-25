import fs from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const INDEX = path.join(ROOT, "data", "servers.json");
const ROOT_SERVERS = path.join(ROOT, "data", "servers");
const MAX_SERVERS = 25;
const RETENTION_MS = 24 * 60 * 60 * 1000;

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return fallback; }
}

const index = await readJson(INDEX, { servers: [] });
let servers = Array.isArray(index.servers) ? index.servers.slice() : [];
const now = Date.now();

servers = servers.filter(s => Date.parse(s.expires_utc || 0) > now && (now - Date.parse(s.uploaded_utc || 0)) < RETENTION_MS);
servers.sort((a, b) => Date.parse(b.uploaded_utc || 0) - Date.parse(a.uploaded_utc || 0));
while (servers.length > MAX_SERVERS) servers.pop();

const keep = new Set(servers.map(s => String(s.server)));
await fs.mkdir(ROOT_SERVERS, { recursive: true });
for (const name of await fs.readdir(ROOT_SERVERS)) {
  if (!keep.has(name)) await fs.rm(path.join(ROOT_SERVERS, name), { recursive: true, force: true });
}

await fs.writeFile(INDEX, JSON.stringify({ generated_utc: new Date().toISOString(), max_servers: MAX_SERVERS, retention_hours: 24, servers }, null, 2) + "\n");
console.log(`Active servers: ${servers.length}`);
