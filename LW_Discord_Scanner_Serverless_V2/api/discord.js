import crypto from "node:crypto";

export const config = {
  api: {
    bodyParser: false
  }
};

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

async function getRawBody(req) {
  const chunks = [];

  for await (const chunk of req) {
    chunks.push(
      Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk)
    );
  }

  return Buffer.concat(chunks);
}

function verifyDiscord(req, rawBody) {
  const signature =
    req.headers["x-signature-ed25519"];

  const timestamp =
    req.headers["x-signature-timestamp"];

  const publicKey =
    String(process.env.DISCORD_PUBLIC_KEY || "").trim();

  if (!signature || !timestamp || !publicKey) {
    return false;
  }

  try {
    const publicKeyDer = Buffer.concat([
      Buffer.from(
        "302a300506032b6570032100",
        "hex"
      ),
      Buffer.from(publicKey, "hex")
    ]);

    const key = crypto.createPublicKey({
      key: publicKeyDer,
      format: "der",
      type: "spki"
    });

    return crypto.verify(
      null,
      Buffer.concat([
        Buffer.from(String(timestamp), "utf8"),
        rawBody
      ]),
      key,
      Buffer.from(String(signature), "hex")
    );
  } catch {
    return false;
  }
}

function guildAllowed(interaction) {
  const allowed =
    String(process.env.ALLOWED_GUILD_ID || "").trim();

  return (
    !allowed ||
    String(interaction.guild_id || "") === allowed
  );
}

function channelAllowed(interaction) {
  const raw =
    String(process.env.ALLOWED_CHANNEL_IDS || "").trim();

  if (!raw) {
    return true;
  }

  const allowed = new Set(
    raw
      .split(",")
      .map(x => x.trim())
      .filter(Boolean)
  );

  return allowed.has(
    String(interaction.channel_id || "")
  );
}

async function dispatchWorkflow(attachment, interaction) {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const branch =
    process.env.GITHUB_BRANCH || "main";
  const workflow =
    process.env.GITHUB_WORKFLOW || "process-scan.yml";
  const token = process.env.GITHUB_TOKEN;

  if (!owner || !repo || !token) {
    throw new Error(
      "GitHub workflow configuration is missing."
    );
  }

  const url =
    `https://api.github.com/repos/` +
    `${owner}/${repo}/actions/workflows/` +
    `${workflow}/dispatches`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "LW-Discord-Scanner"
    },
    body: JSON.stringify({
      ref: branch,
      inputs: {
        attachment_url: String(attachment.url),
        filename: String(
          attachment.filename || "scan.zip"
        ),
        channel_id: String(
          interaction.channel_id || ""
        ),
        guild_id: String(
          interaction.guild_id || ""
        )
      }
    })
  });

  if (!response.ok) {
    const text = await response.text();

    throw new Error(
      `GitHub workflow dispatch failed: ${response.status} ${text}`
    );
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return send(
      res,
      405,
      { error: "Method not allowed" }
    );
  }

  const rawBody = await getRawBody(req);

  if (!verifyDiscord(req, rawBody)) {
    return send(
      res,
      401,
      { error: "Invalid Discord signature" }
    );
  }

  let interaction;

  try {
    interaction = JSON.parse(
      rawBody.toString("utf8")
    );
  } catch {
    return send(
      res,
      400,
      { error: "Invalid JSON" }
    );
  }

  // Discord endpoint verification
  if (interaction.type === 1) {
    return send(res, 200, { type: 1 });
  }

  // /scan
  if (
    interaction.type === 2 &&
    interaction.data?.name === "scan"
  ) {
    if (!guildAllowed(interaction)) {
      return send(res, 200, {
        type: 4,
        data: {
          content:
            "LW Scanner is not enabled in this server.",
          flags: 64
        }
      });
    }

    if (!channelAllowed(interaction)) {
      return send(res, 200, {
        type: 4,
        data: {
          content:
            "Please use #lw-scanner for scanner uploads.",
          flags: 64
        }
      });
    }

    const option =
      (interaction.data?.options || []).find(
        x => x.name === "file"
      );

    const attachment =
      option?.value
        ? interaction.data?.resolved?.attachments?.[
            option.value
          ]
        : null;

    if (
      !attachment?.url ||
      !/\.(csv|zip)$/i.test(
        attachment.filename || ""
      )
    ) {
      return send(res, 200, {
        type: 4,
        data: {
          content:
            "Please attach a .csv or .zip scanner export.",
          flags: 64
        }
      });
    }

    try {
      await dispatchWorkflow(
        attachment,
        interaction
      );

      return send(res, 200, {
        type: 4,
        data: {
          content:
            "📥 Scan received. Processing has started. I’ll post the Scanner View when it is ready."
        }
      });

    } catch (error) {
      return send(res, 200, {
        type: 4,
        data: {
          content:
            `❌ Scan could not be queued: ${error.message}`,
          flags: 64
        }
      });
    }
  }

  return send(res, 200, {
    type: 4,
    data: {
      content: "Unsupported interaction."
    }
  });
}
