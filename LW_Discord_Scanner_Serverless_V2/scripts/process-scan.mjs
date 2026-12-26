import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = process.cwd();
const DATA_ROOT = path.join(ROOT, "data", "servers");
const INDEX_PATH = path.join(ROOT, "data", "servers.json");

const TAB_FILES = {
  tasks: "tasks.csv",
  players: "players.csv",
  resources: "resources.csv",
  trucks: "trucks.csv",
  squads: "squad_data.csv"
};

const TAB_RECOGNITION = {
  tasks: ["task_id", "task_star", "plunders_left", "task_end_utc"],
  players: ["display_name", "hq_level", "shield_until", "power_value"],
  resources: [
    "resource_family",
    "resource_level",
    "gathering_status",
    "squad_power"
  ],
  trucks: ["truck_uuid", "truck_name", "truck_status", "arrival_seconds"],
  squads: ["squad_uid", "player_name", "squad_type", "power"]
};

const TAB_ORDER = ["tasks", "players", "resources", "trucks", "squads"];

const MAX_SERVERS = 25;
const RETENTION_MS = 24 * 60 * 60 * 1000;

function args(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : "";
}

const attachmentUrl = args("--attachment-url");
const filename = args("--filename") || "scan.zip";
const channelId = args("--channel-id");
const viewerBaseUrl = process.env.VIEWER_BASE_URL || "";

if (!attachmentUrl || !channelId) {
  throw new Error("Missing workflow inputs.");
}

function nowIso() {
  return new Date().toISOString();
}

function plus24h(iso) {
  return new Date(
    new Date(iso).getTime() + RETENTION_MS
  ).toISOString();
}

function cleanServer(v) {
  const s = String(v ?? "").trim();
  return (
    s.replace(/[^0-9A-Za-z_-]/g, "_").slice(0, 64) ||
    "unknown"
  );
}

function decodeCsv(buf) {
  const encodings = ["utf8", "utf16le", "latin1"];

  for (const enc of encodings) {
    try {
      const s = Buffer.from(buf).toString(enc);

      if (s.includes(",") && /\n/.test(s)) {
        return s.replace(/^\uFEFF/, "");
      }
    } catch {}
  }

  return Buffer.from(buf)
    .toString("utf8")
    .replace(/^\uFEFF/, "");
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];

    if (c === '"' && quoted && n === '"') {
      cell += '"';
      i++;
      continue;
    }

    if (c === '"') {
      quoted = !quoted;
      continue;
    }

    if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
      continue;
    }

    if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && n === "\n") {
        i++;
      }

      row.push(cell);

      if (row.some(v => String(v).trim() !== "")) {
        rows.push(row);
      }

      row = [];
      cell = "";
      continue;
    }

    cell += c;
  }

  if (cell !== "" || row.length) {
    row.push(cell);

    if (row.some(v => String(v).trim() !== "")) {
      rows.push(row);
    }
  }

  if (!rows.length) {
    return [];
  }

  const headers = rows[0].map(v => String(v).trim());

  return rows.slice(1).map(values => {
    const obj = {};

    headers.forEach((h, i) => {
      if (h) {
        obj[h] = String(values[i] ?? "").trim();
      }
    });

    return obj;
  });
}

function inferTab(rows, memberName) {
  const lower = path.basename(memberName).toLowerCase();

  for (const tab of TAB_ORDER) {
    if (lower === TAB_FILES[tab]) {
      return tab;
    }
  }

  const keys = new Set(Object.keys(rows[0] || {}));

  let best = null;
  let bestScore = 0;

  for (const [tab, expected] of Object.entries(TAB_RECOGNITION)) {
    const score = expected.filter(k => keys.has(k)).length;

    if (score > bestScore) {
      best = tab;
      bestScore = score;
    }
  }

  return bestScore >= 2 ? best : null;
}

function compactRows(rows, tab) {
  if (tab !== "players") {
    return rows;
  }

  return rows.map(r => {
    const x = { ...r };
    delete x.payload;
    return x;
  });
}

function serverFromRows(tabs) {
  for (const rows of Object.values(tabs)) {
    for (const r of rows.slice(0, 500)) {
      if (r.server) {
        return String(r.server);
      }

      if (r.server_id) {
        return String(r.server_id);
      }
    }
  }

  return "unknown";
}

function latestSource(tabs) {
  const keys = [
    "last_seen_utc",
    "last_seen",
    "live_updated_at",
    "first_seen_utc"
  ];

  const values = [];

  for (const rows of Object.values(tabs)) {
    for (const r of rows) {
      for (const k of keys) {
        if (r[k]) {
          values.push(r[k]);
          break;
        }
      }
    }
  }

  if (!values.length) {
    return "";
  }

  return values.sort().at(-1);
}

async function listFiles(root) {
  const out = [];

  async function walk(dir) {
    for (const entry of await fs.readdir(dir, {
      withFileTypes: true
    })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        await walk(full);
      } else {
        out.push(full);
      }
    }
  }

  await walk(root);
  return out;
}

async function loadScan(buffer, name) {
  const tabs = {};

  if (/\.zip$/i.test(name)) {
    const temp = await fs.mkdtemp(
      path.join(
        process.env.RUNNER_TEMP || "/tmp",
        "lwscan-"
      )
    );

    const zipPath = path.join(temp, "upload.zip");
    const extractDir = path.join(temp, "extract");

    await fs.mkdir(extractDir, {
      recursive: true
    });

    try {
      await fs.writeFile(zipPath, buffer);

      await execFileAsync(
        "unzip",
        ["-q", zipPath, "-d", extractDir]
      );

      const members = await listFiles(extractDir);

      for (const [tab, expected] of Object.entries(TAB_FILES)) {
        const member = members.find(
          m =>
            path.basename(m).toLowerCase() === expected
        );

        if (!member) {
          continue;
        }

        const raw = await fs.readFile(member);

        tabs[tab] = compactRows(
          parseCsv(decodeCsv(raw)),
          tab
        );
      }
    } finally {
      await fs.rm(temp, {
        recursive: true,
        force: true
      });
    }
  } else if (/\.csv$/i.test(name)) {
    const rows = parseCsv(decodeCsv(buffer));
    const tab = inferTab(rows, name);

    if (!tab) {
      throw new Error(
        "Could not identify this CSV as a supported scanner tab."
      );
    }

    tabs[tab] = compactRows(rows, tab);
  } else {
    throw new Error(
      "Only .csv and .zip are supported."
    );
  }

  if (!Object.keys(tabs).length) {
    throw new Error(
      "No supported scanner CSV files were found."
    );
  }

  return tabs;
}

async function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(
      await fs.readFile(file, "utf8")
    );
  } catch {
    return fallback;
  }
}

async function ensureDirs() {
  await fs.mkdir(DATA_ROOT, {
    recursive: true
  });
}

async function deleteServer(server) {
  await fs.rm(
    path.join(
      DATA_ROOT,
      cleanServer(server)
    ),
    {
      recursive: true,
      force: true
    }
  );
}

async function updateIndex(server, tabs, meta) {
  const index = await readJsonSafe(
    INDEX_PATH,
    { servers: [] }
  );

  let servers = Array.isArray(index.servers)
    ? index.servers
    : [];

  const cutoff =
    Date.now() - RETENTION_MS;

  const expired = servers.filter(
    s =>
      Date.parse(
        s.expires_utc || ""
      ) <= cutoff
  );

  // Remove expired server directories.
  for (const s of expired) {
    await deleteServer(s.server);
  }

  // Remove expired records from the index.
  servers = servers.filter(
    s =>
      !expired.some(
        e =>
          String(e.server) ===
          String(s.server)
      )
  );

  // IMPORTANT:
  // main() has already deleted/recreated the current
  // server directory and written the new JSON files.
  //
  // Therefore, when replacing an existing server,
  // remove ONLY the old index record.
  //
  // Do NOT call deleteServer(server) here.
  servers = servers.filter(
    s =>
      String(s.server) !==
      String(server)
  );

  const record = {
    server: String(server),
    source_name: filename,
    uploaded_utc: meta.uploaded_utc,
    expires_utc: meta.expires_utc,
    latest_source_utc: meta.latest_source_utc,
    tabs: meta.tabs,
    counts: meta.counts
  };

  servers.push(record);

  servers.sort(
    (a, b) =>
      Date.parse(b.uploaded_utc || 0) -
      Date.parse(a.uploaded_utc || 0)
  );

  // Keep at most 25 servers.
  while (servers.length > MAX_SERVERS) {
    const removed = servers.pop();
    await deleteServer(removed.server);
  }

  servers.sort(
    (a, b) =>
      Date.parse(b.uploaded_utc || 0) -
      Date.parse(a.uploaded_utc || 0)
  );

  await fs.mkdir(
    path.dirname(INDEX_PATH),
    {
      recursive: true
    }
  );

  await fs.writeFile(
    INDEX_PATH,
    JSON.stringify(
      {
        generated_utc: nowIso(),
        max_servers: MAX_SERVERS,
        retention_hours: 24,
        servers
      },
      null,
      2
    ) + "\n"
  );

  return {
    servers,
    record
  };
}

async function sendDiscordResult({
  server,
  meta,
  status = "ok",
  error = ""
}) {
  const token =
    process.env.DISCORD_BOT_TOKEN || "";

  if (!token || !channelId) {
    console.error(
      "Discord result credentials are missing."
    );
    return;
  }

  const counts = Object.entries(
    meta?.counts || {}
  )
    .map(
      ([k, v]) =>
        `**${
          k[0].toUpperCase() + k.slice(1)
        }:** ${Number(v).toLocaleString()}`
    )
    .join(" • ");

  const description =
    status === "ok"
      ? `**Server:** ${server}\n` +
        `**Uploaded:** ${meta.uploaded_utc} UTC\n` +
        `**Expires:** ${meta.expires_utc} UTC\n\n` +
        counts
      : `❌ ${error}`;

  const body = {
    embeds: [
      {
        title:
          status === "ok"
            ? "⚔️ LW Scanner Ready"
            : "⚠️ LW Scanner Failed",
        description,
        color:
          status === "ok"
            ? 0x3156D9
            : 0xD94C4C,
        footer: {
          text:
            "Countdowns run in each viewer's browser; UTC is the source of truth."
        }
      }
    ],

    components:
      status === "ok" && viewerBaseUrl
        ? [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 5,
                  label: "Open Scanner View",
                  url:
                    `${viewerBaseUrl.replace(
                      /\/$/,
                      ""
                    )}/?server=${encodeURIComponent(
                      server
                    )}`
                }
              ]
            }
          ]
        : []
  };

  const res = await fetch(
    `https://discord.com/api/v10/channels/${encodeURIComponent(
      channelId
    )}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bot ${token}`,
        "Content-Type":
          "application/json"
      },
      body: JSON.stringify(body)
    }
  );

  if (!res.ok) {
    console.error(
      "Discord result send failed:",
      res.status,
      await res.text()
    );
  }
}

async function main() {
  await ensureDirs();

  const response =
    await fetch(attachmentUrl);

  if (!response.ok) {
    throw new Error(
      `Discord attachment download failed: ${response.status}`
    );
  }

  const buffer = Buffer.from(
    await response.arrayBuffer()
  );

  const tabs =
    await loadScan(
      buffer,
      filename
    );

  const server =
    cleanServer(
      serverFromRows(tabs)
    );

  if (server === "unknown") {
    throw new Error(
      "Server number could not be detected from the scanner export."
    );
  }

  const uploaded_utc =
    nowIso();

  const expires_utc =
    plus24h(uploaded_utc);

  const latest_source_utc =
    latestSource(tabs);

  const serverDir =
    path.join(
      DATA_ROOT,
      server
    );

  // Replace the current snapshot for this server.
  await fs.rm(
    serverDir,
    {
      recursive: true,
      force: true
    }
  );

  await fs.mkdir(
    serverDir,
    {
      recursive: true
    }
  );

  const counts = {};

  for (const [tab, rows] of Object.entries(tabs)) {
    counts[tab] = rows.length;

    await fs.writeFile(
      path.join(
        serverDir,
        `${tab}.json`
      ),
      JSON.stringify(rows),
      "utf8"
    );
  }

  const meta = {
    server,
    source_name: filename,
    uploaded_utc,
    expires_utc,
    latest_source_utc,
    tabs: Object.keys(tabs),
    counts
  };

  await fs.writeFile(
    path.join(
      serverDir,
      "manifest.json"
    ),
    JSON.stringify(
      meta,
      null,
      2
    ) + "\n",
    "utf8"
  );

  // Update only the index here.
  // This function no longer deletes the new server directory.
  await updateIndex(
    server,
    tabs,
    meta
  );

  await sendDiscordResult({
    server,
    meta,
    status: "ok"
  });

  console.log(
    `Processed server ${server}; ${JSON.stringify(
      counts
    )}`
  );
}

try {
  await main();
} catch (error) {
  console.error(error);

  await sendDiscordResult({
    status: "error",
    meta: null,
    server: "unknown",
    error:
      error?.message ||
      String(error)
  });

  process.exitCode = 1;
}
