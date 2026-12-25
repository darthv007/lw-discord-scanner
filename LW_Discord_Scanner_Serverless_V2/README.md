# LW Discord Scanner — Serverless V2

This version is designed for:

- PC can be completely OFF after deployment.
- Discord `/scan` slash command with a CSV or ZIP attachment.
- Public scanner viewer on Vercel Hobby (free) with data stored in a public GitHub repository.
- Maximum 25 active servers at once.
- One current snapshot per server.
- Same-server upload overwrites the previous snapshot, across all tabs together.
- Every successful upload resets that server's 24-hour retention timer.
- Expired servers are removed automatically by a scheduled GitHub Action.
- If a 26th server is added, the oldest active server is removed.
- Each tab loads only its own JSON dataset, so phones do not download every tab at once.
- Sorting, filtering, shield countdowns, task countdowns, browser-local timezone display and power-in-M formatting stay in the browser.

## Current Discord workflow

Use `/scan` and attach the scanner `.zip` or `.csv`.

This serverless design does **not** require a Gateway bot process running on your PC. That means the old `@LW Scanner + attachment` automatic-message behavior is not used in this version. The reliable no-PC workflow is the slash command:

`/scan file:<scanner.zip>`

Discord sends the interaction to the Vercel endpoint. Vercel queues a GitHub Actions workflow. GitHub Actions downloads and processes the scanner export, writes the server snapshot, commits it, and posts the final "Open Scanner View" button back to Discord.

## Accounts/services

1. GitHub Free account.
2. Public GitHub repository for this project and the public scan data.
3. Vercel Hobby project for the Discord interaction endpoint + static viewer. Vercel documents Hobby as a $0 plan with monthly included limits; it is not the paid Pro plan. Do not start a Pro trial or add paid services.

## Repository setup

Create a **public** GitHub repository and copy this project into it.

After the first push, keep these paths:

- `api/discord.js`
- `viewer/index.html`
- `viewer/config.js`
- `scripts/process-scan.mjs`
- `scripts/cleanup.mjs`
- `.github/workflows/process-scan.yml`
- `.github/workflows/cleanup.yml`

### GitHub Actions permissions

Repository Settings → Actions → General:

- Workflow permissions: **Read and write permissions**
- Allow GitHub Actions to create and approve pull requests: not required

The workflow uses the built-in `GITHUB_TOKEN` to commit scan data and cleanup changes.

### GitHub token for Vercel

Create a **fine-grained personal access token** for the repository. Give it the minimum repository access required to trigger the `process-scan.yml` workflow. Put the token only in Vercel Environment Variables as `GITHUB_TOKEN`. Never put the token in the repository or `viewer/config.js`.

### Discord bot token for GitHub Actions

Repository Settings → Secrets and variables → Actions → New repository secret:

- `DISCORD_BOT_TOKEN` = your LW Scanner bot token
- `VIEWER_BASE_URL` = the Vercel viewer URL

The Action uses the bot token only to post the final result into the same Discord channel. It is never placed in workflow inputs or public files.

## Vercel setup

Import the GitHub repository into Vercel.

Add these environment variables to the Hobby project:

- `DISCORD_PUBLIC_KEY`
- `GITHUB_OWNER`
- `GITHUB_REPO`
- `GITHUB_BRANCH` = `main`
- `GITHUB_WORKFLOW` = `process-scan.yml`
- `GITHUB_TOKEN`
- `ALLOWED_GUILD_ID` = your alliance server ID (recommended)
- `ALLOWED_CHANNEL_IDS` = comma-separated allowed upload channel IDs (optional)

The Vercel project only handles the small Discord interaction request. It queues a GitHub Actions workflow and immediately returns a queued message. The scan processing is done by GitHub Actions so a large scanner ZIP is not posted into a Vercel function request body. The Action then posts the final result using the bot token stored as a GitHub secret.

## Viewer data URL

Edit `viewer/config.js`:

```js
window.LW_DATA_BASE = "https://raw.githubusercontent.com/YOUR_USER/YOUR_REPO/main/data";
```

The repository must be public because the viewer reads the published scanner JSON from the public GitHub raw path.

## Discord Developer Portal

In the Discord Developer Portal:

1. Open the `lwscan` application.
2. General Information → copy **Application ID** and **Public Key**.
3. Set the **Interactions Endpoint URL** to:

`https://YOUR-VERCEL-DOMAIN/api/discord`

Discord verifies this endpoint with a `PING` request and signature headers. The endpoint implements both.

4. Keep the `bot` and `applications.commands` installation scopes.
5. The slash command is registered with `scripts/register-command.mjs`.

### Register `/scan`

Run locally once:

```powershell
$env:DISCORD_TOKEN="YOUR_BOT_TOKEN"
$env:DISCORD_APPLICATION_ID="YOUR_APPLICATION_ID"
$env:DISCORD_GUILD_ID="YOUR_ALLIANCE_SERVER_ID"
npm install
node scripts/register-command.mjs
```

Do **not** share the bot token. It is only used for command registration here. The Vercel runtime does not need the Gateway bot token.

## Test

In your alliance Discord server:

```text
/scan
```

Attach the scanner export ZIP.

The GitHub Action will process it and send back:

- server number
- row counts
- upload timestamp
- 24-hour expiry
- Open Scanner View button

## Data rules implemented

- Max servers: 25
- Retention: 24 hours from latest successful upload per server
- Same server upload: overwrite, not duplicate
- All tabs replaced together for the same server
- If server #26 arrives, oldest active server is removed
- Cleanup Action runs hourly
- Client countdowns use absolute timestamps and `Date.now()` so users in different countries see the same remaining time.
- Local date/time uses the viewer's browser timezone.
- Power is formatted in M (e.g. `23.5M`).
- Players: Min/Max HQ inputs, shield is a sortable field rather than a filter.
- Tasks: Ready to Plunder includes active tasks plus completed tasks with at least 1 plunder remaining.
