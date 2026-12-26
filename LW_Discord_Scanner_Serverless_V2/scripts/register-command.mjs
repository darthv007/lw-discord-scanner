const token = process.env.DISCORD_TOKEN;
const applicationId = process.env.DISCORD_APPLICATION_ID;
const guildId = process.env.DISCORD_GUILD_ID;

if (!token || !applicationId || !guildId) {
  console.error(
    "Set DISCORD_TOKEN, DISCORD_APPLICATION_ID and DISCORD_GUILD_ID first."
  );
  process.exit(1);
}

const command = {
  name: "scan",
  description:
    "Upload a Last War scanner CSV/ZIP and publish the scanner viewer",
  options: [
    {
      type: 11,
      name: "file",
      description: "Scanner CSV or ZIP export",
      required: true
    }
  ]
};

const url =
  `https://discord.com/api/v10/applications/` +
  `${applicationId}/guilds/${guildId}/commands`;

const res = await fetch(url, {
  method: "PUT",
  headers: {
    "Authorization": `Bot ${token}`,
    "Content-Type": "application/json"
  },
  body: JSON.stringify([command])
});

const body = await res.text();

if (!res.ok) {
  console.error(body);
  process.exit(1);
}

console.log("Registered /scan:", body); 
