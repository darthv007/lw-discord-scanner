import nacl from "tweetnacl";

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json"
    }
  });
}

async function getRawBody(request) {
  return await request.text();
}

function verifyDiscord(request, rawBody) {
  const signature =
    request.headers.get("x-signature-ed25519");

  const timestamp =
    request.headers.get("x-signature-timestamp");

  const publicKey =
    process.env.DISCORD_PUBLIC_KEY || "";

  if (!signature || !timestamp || !publicKey) {
    return false;
  }

  try {
    return nacl.sign.detached.verify(
      Buffer.from(`${timestamp}${rawBody}`),
      Buffer.from(signature, "hex"),
      Buffer.from(publicKey, "hex")
    );
  } catch {
    return false;
  }
}

function guildAllowed(interaction) {
  const allowed =
    (process.env.ALLOWED_GUILD_ID || "").trim();

  return (
    !allowed ||
    String(interaction.guild_id || "") === allowed
  );
}

function channelAllowed(interaction) {
  const raw =
    (process.env.ALLOWED_CHANNEL_IDS || "").trim();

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
    process.env.GITHUB_WORKFLOW ||
    "process-scan.yml";
  const token =
    process.env.GITHUB_TOKEN;

  if (!owner || !repo || !token) {
    throw new Error(
      "GitHub configuration is missing."
    );
  }

  const url =
    `https://api.github.com/repos/` +
    `${owner}/${repo}/actions/workflows/` +
    `${workflow}/dispatches`;

  const body = {
    ref: branch,
    inputs: {
      attachment_url:
        String(attachment.url || ""),

      filename:
        String(
          attachment.filename ||
          "scan.zip"
        ),

      channel_id:
        String(
          interaction.channel_id || ""
        ),

      guild_id:
        String(
          interaction.guild_id || ""
        )
    }
  };

  const result = await fetch(url, {
    method: "POST",

    headers: {
      Authorization:
        `Bearer ${token}`,

      Accept:
        "application/vnd.github+json",

      "X-GitHub-Api-Version":
        "2022-11-28",

      "Content-Type":
        "application/json",

      "User-Agent":
        "LW-Discord-Scanner"
    },

    body: JSON.stringify(body)
  });

  if (!result.ok) {
    const text =
      await result.text();

    throw new Error(
      `GitHub workflow failed: ` +
      `${result.status} ${text}`
    );
  }
}

export default async function handler(request) {

  if (request.method !== "POST") {
    return response(
      { error: "Method not allowed" },
      405
    );
  }

  const rawBody =
    await getRawBody(request);

  if (
    !verifyDiscord(
      request,
      rawBody
    )
  ) {
    return response(
      {
        error:
          "Invalid Discord signature"
      },
      401
    );
  }

  let interaction;

  try {
    interaction =
      JSON.parse(rawBody);
  } catch {
    return response(
      {
        error: "Invalid JSON"
      },
      400
    );
  }

  // Discord endpoint verification
  if (interaction.type === 1) {
    return response({
      type: 1
    });
  }

  // /scan
  if (
    interaction.type === 2 &&
    interaction.data?.name === "scan"
  ) {

    if (!guildAllowed(interaction)) {
      return response({
        type: 4,
        data: {
          content:
            "LW Scanner is not enabled in this server.",
          flags: 64
        }
      });
    }

    if (
      !channelAllowed(interaction)
    ) {
      return response({
        type: 4,
        data: {
          content:
            "LW Scanner is not enabled in this channel.",
          flags: 64
        }
      });
    }

    const option =
      (
        interaction.data?.options || []
      ).find(
        item =>
          item.name === "file"
      );

    const attachmentId =
      option?.value;

    const attachment =
      attachmentId
        ? interaction.data
            ?.resolved
            ?.attachments
            ?.[attachmentId]
        : null;

    if (
      !attachment ||
      !attachment.url ||
      !/\.(csv|zip)$/i.test(
        attachment.filename || ""
      )
    ) {
      return response({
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

      return response({
        type: 4,
        data: {
          content:
            "📥 Scan received. Processing has started."
        }
      });

    } catch (error) {

      return response({
        type: 4,
        data: {
          content:
            `❌ ${error.message}`,
          flags: 64
        }
      });
    }
  }

  return response({
    type: 4,
    data: {
      content:
        "Unsupported interaction.",
      flags: 64
    }
  });
}
