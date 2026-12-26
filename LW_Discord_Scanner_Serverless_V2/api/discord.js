import crypto from "node:crypto";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json"
    }
  });
}

function verifyDiscord(request, rawBody) {
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  const publicKeyHex = process.env.DISCORD_PUBLIC_KEY || "";

  if (!signature || !timestamp || !publicKeyHex) {
    return false;
  }

  try {
    const keyDer = Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(publicKeyHex, "hex")
    ]);

    const publicKey = crypto.createPublicKey({
      key: keyDer,
      format: "der",
      type: "spki"
    });

    return crypto.verify(
      null,
      Buffer.from(`${timestamp}${rawBody}`),
      publicKey,
      Buffer.from(signature, "hex")
    );
  } catch {
    return false;
  }
}

function channelAllowed(interaction) {
  const raw = process.env.ALLOWED_CHANNEL_IDS || "";

  if (!raw.trim()) {
    return true;
  }

  const allowed = new Set(
    raw
      .split(",")
      .map(x => x.trim())
      .filter(Boolean)
  );

  return allowed.has(String(interaction.channel_id || ""));
}

function guildAllowed(interaction) {
  const expected = (process.env.ALLOWED_GUILD_ID || "").trim();

  return (
    !expected ||
    String(interaction.guild_id || "") === expected
  );
}

async function dispatchWorkflow({ attachment, interaction }) {
  const owner = process.env.GITHUB_OWNER;
  const repo = process.env.GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  const workflow = process.env.GITHUB_WORKFLOW || "process-scan.yml";
  const token = process.env.GITHUB_TOKEN;

  if (!owner || !repo || !token) {
    throw new Error(
      "GitHub deployment variables are missing in Vercel."
    );
  }

  const url =
    `https://api.github.com/repos/` +
    `${encodeURIComponent(owner)}/` +
    `${encodeURIComponent(repo)}/` +
    `actions/workflows/` +
    `${encodeURIComponent(workflow)}/dispatches`;

  const payload = {
    ref: branch,
    inputs: {
      attachment_url: String(attachment.url || ""),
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
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "LW-Discord-Scanner"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const text = await response.text();

    throw new Error(
      `GitHub workflow dispatch failed: ` +
      `${response.status} ${text}`
    );
  }
}

export default async function handler(request) {
  if (request.method !== "POST") {
    return json(
      { error: "Method not allowed" },
      405
    );
  }

  // IMPORTANT:
  // Read the exact raw request body BEFORE parsing JSON.
  const rawBody = await request.text();

  if (!verifyDiscord(request, rawBody)) {
    return json(
      { error: "Invalid Discord signature" },
      401
    );
  }

  let interaction;

  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return json(
      { error: "Invalid JSON" },
      400
    );
  }

  // Discord endpoint verification
  if (interaction.type === 1) {
    return json({ type: 1 });
  }

  // /scan command
  if (
    interaction.type === 2 &&
    interaction.data?.name === "scan"
  ) {
    if (!guildAllowed(interaction)) {
      return json({
        type: 4,
        data: {
          content:
            "This LW Scanner is not enabled in this server.",
          flags: 64
        }
      });
    }

    if (!channelAllowed(interaction)) {
      return json({
        type: 4,
        data: {
          content:
            "This channel is not enabled for LW Scanner.",
          flags: 64
        }
      });
    }

    const attachmentOption =
      (interaction.data?.options || []).find(
        x => x.name === "file"
      );

    const attachmentId =
      attachmentOption?.value;

    const attachment =
      attachmentId
        ? interaction.data?.resolved?.attachments?.[
            attachmentId
          ]
        : null;

    if (
      !attachment ||
      !attachment.url ||
      !/\.(csv|zip)$/i.test(
        attachment.filename || ""
      )
    ) {
      return json({
        type: 4,
        data: {
          content:
            "Please attach a `.csv` or `.zip` scanner export.",
          flags: 64
        }
      });
    }

    try {
      await dispatchWorkflow({
        attachment,
        interaction
      });

      return json({
        type: 4,
        data: {
          content:
            "📥 Scan queued. I’ll post the Scanner View here when processing is complete."
        }
      });
    } catch (error) {
      return json({
        type: 4,
        data: {
          content:
            `❌ Could not queue this scan: ${error.message}`,
          flags: 64
        }
      });
    }
  }

  return json({
    type: 4,
    data: {
      content: "Unsupported interaction."
    }
  });
}
