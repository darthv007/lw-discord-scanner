import crypto from "node:crypto";

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body);
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export const config = { api: { bodyParser: false } };

function verifyDiscord(req, body) {
  const signature = req.headers["x-signature-ed25519"];
  const timestamp = req.headers["x-signature-timestamp"];
  const publicKeyHex = process.env.DISCORD_PUBLIC_KEY || "";
  if (!signature || !timestamp || !publicKeyHex) return false;

  try {
    const keyDer = Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(publicKeyHex, "hex")
    ]);
    const publicKey = crypto.createPublicKey({ key: keyDer, format: "der", type: "spki" });
    return crypto.verify(
      null,
      Buffer.concat([Buffer.from(String(timestamp)), body]),
      publicKey,
      Buffer.from(String(signature), "hex")
    );
  } catch {
    return false;
  }
}

function channelAllowed(interaction) {
  const raw = process.env.ALLOWED_CHANNEL_IDS || "";
  if (!raw.trim()) return true;
  const allowed = new Set(raw.split(",").map(x => x.trim()).filter(Boolean));
  return allowed.has(String(interaction.channel_id || ""));
}

function guildAllowed(interaction) {
  const expected = (process.env.ALLOWED_GUILD_ID || "").trim();
  return !expected || String(interaction.guild_id || "") === expected;
}

async function dispatchWorkflow({ attachment, interaction }) {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  const workflow = process.env.GITHUB_WORKFLOW || "process-scan.yml";
  const token = process.env.GITHUB_TOKEN;
  if (!owner || !repo || !token) throw new Error("GitHub deployment variables are missing in Vercel.");

  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const payload = {
    ref: branch,
    inputs: {
      attachment_url: String(attachment.url || ""),
      filename: String(attachment.filename || "scan.zip"),
      channel_id: String(interaction.channel_id || ""),
      guild_id: String(interaction.guild_id || "")
    }
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "LW-Discord-Scanner"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`GitHub workflow dispatch failed: ${response.status} ${text}`);
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });

  const body = await rawBody(req);
  if (!verifyDiscord(req, body)) return json(res, 401, { error: "Invalid Discord signature" });

  let interaction;
  try {
    interaction = JSON.parse(body.toString("utf8"));
  } catch {
    return json(res, 400, { error: "Invalid JSON" });
  }

  // Discord PING verification.
  if (interaction.type === 1) return json(res, 200, { type: 1 });

  // Slash command.
  if (interaction.type === 2 && interaction.data?.name === "scan") {
    if (!guildAllowed(interaction)) {
      return json(res, 200, {
        type: 4,
        data: { content: "This LW Scanner is not enabled in this server.", flags: 64 }
      });
    }
    if (!channelAllowed(interaction)) {
      return json(res, 200, {
        type: 4,
        data: { content: "This channel is not enabled for LW Scanner.", flags: 64 }
      });
    }

    const attachmentOption = (interaction.data?.options || []).find(x => x.name === "file");
    const attachmentId = attachmentOption?.value;
    const attachment = attachmentId ? interaction.data?.resolved?.attachments?.[attachmentId] : null;

    if (!attachment || !attachment.url || !/\.(csv|zip)$/i.test(attachment.filename || "")) {
      return json(res, 200, {
        type: 4,
        data: { content: "Please attach a `.csv` or `.zip` scanner export.", flags: 64 }
      });
    }

    try {
      await dispatchWorkflow({ attachment, interaction });
      return json(res, 200, { type: 4, data: { content: "📥 Scan queued. I’ll post the Scanner View here when processing is complete." } });
    } catch (error) {
      return json(res, 200, {
        type: 4,
        data: { content: `❌ Could not queue this scan: ${error.message}`, flags: 64 }
      });
    }
  }

  return json(res, 200, { type: 4, data: { content: "Unsupported interaction.", flags: 64 } });
}
