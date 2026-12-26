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

  const publicKeyHex =
    String(process.env.DISCORD_PUBLIC_KEY || "")
      .trim();

  if (
    !signature ||
    !timestamp ||
    !publicKeyHex
  ) {
    return false;
  }

  if (!/^[0-9a-fA-F]{64}$/.test(publicKeyHex)) {
    return false;
  }

  if (
    !/^[0-9a-fA-F]{128}$/.test(
      String(signature)
    )
  ) {
    return false;
  }

  try {
    const publicKeyDer = Buffer.concat([
      Buffer.from(
        "302a300506032b6570032100",
        "hex"
      ),
      Buffer.from(
        publicKeyHex,
        "hex"
      )
    ]);

    const publicKey =
      crypto.createPublicKey({
        key: publicKeyDer,
        format: "der",
        type: "spki"
      });

    const message =
      Buffer.concat([
        Buffer.from(
          String(timestamp),
          "utf8"
        ),
        rawBody
      ]);

    return crypto.verify(
      null,
      message,
      publicKey,
      Buffer.from(
        String(signature),
        "hex"
      )
    );

  } catch {
    return false;
  }
}

function guildAllowed(interaction) {
  const allowed =
    String(
      process.env.ALLOWED_GUILD_ID || ""
    ).trim();

  if (!allowed) {
    return true;
  }

  return (
    String(
      interaction.guild_id || ""
    ) === allowed
  );
}

export default async function handler(
  req,
  res
) {
  if (req.method !== "POST") {
    return send(
      res,
      405,
      { error: "Method not allowed" }
    );
  }

  const rawBody =
    await getRawBody(req);

  if (
    !verifyDiscord(
      req,
      rawBody
    )
  ) {
    return send(
      res,
      401,
      {
        error:
          "Invalid Discord signature"
      }
    );
  }

  let interaction;

  try {
    interaction =
      JSON.parse(
        rawBody.toString("utf8")
      );
  } catch {
    return send(
      res,
      400,
      {
        error: "Invalid JSON"
      }
    );
  }

  // Discord endpoint verification
  if (interaction.type === 1) {
    return send(
      res,
      200,
      { type: 1 }
    );
  }

  // Slash command
  if (
    interaction.type === 2 &&
    interaction.data?.name === "scan"
  ) {
    if (
      !guildAllowed(interaction)
    ) {
      return send(
        res,
        200,
        {
          type: 4,
          data: {
            content:
              "LW Scanner is not enabled in this server.",
            flags: 64
          }
        }
      );
    }

    return send(
      res,
      200,
      {
        type: 4,
        data: {
          content:
            "📥 Scan command received."
        }
      }
    );
  }

  return send(
    res,
    200,
    {
      type: 4,
      data: {
        content:
          "Unsupported interaction."
      }
    }
  );
}
