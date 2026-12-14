# discord-music-bot

Discord music bot on **Lavalink v4** — slash commands, button player, queue, loop, autoplay, seek, shuffle and audio filters.

- **Library:** discord.js v14 + [Shoukaku](https://github.com/shipgirlproject/Shoukaku) (Lavalink v4 client)
- **Node:** Lavalink `lavalink.cloudewave.in:2336` (v4.2.2, no SSL, password `cloudewave.in`)
- **Audio:** streamed from Lavalink, no ffmpeg or yt-dlp needed on the bot host

## Requirements

- Node.js **22.12+**
- A Discord bot token
- A reachable Lavalink v4 node (the cloudewave one is preconfigured)

## Setup

```powershell
# 1. install
npm install

# 2. drop your token in
copy .env.example .env
#    edit .env → DISCORD_TOKEN=your_token

# 3. run
npm start
```

Expected output:

```
[bot] yourbot#0000 online
[bot] 19 slash commands registered
[lavalink] cloudewave ready
```

### Discord application settings

1. <https://discord.com/developers/applications> → your app → **Bot** → enable **Server Members Intent is not required**; the bot only needs `Guilds` + `Guild Voice States`.
2. **OAuth2 → URL Generator**: scope `bot` + `applications.commands`, permissions `View Channels`, `Send Messages`, `Connect`, `Speak`.
3. Open the generated link and invite the bot.

## Commands

| Command | What it does |
| --- | --- |
| `/play <query>` | URL, playlist URL or search text — queues it |
| `/pause` `/resume` | pause / resume |
| `/skip` `/previous` | move through the queue and history |
| `/stop` | stop and clear the queue |
| `/queue [page]` | now playing + paged queue |
| `/nowplaying` | current track panel |
| `/seek <time>` | `90`, `1:30` or `1:02:03` |
| `/volume <0-500>` | filter volume, 100 = normal |
| `/filter <preset>` | `clean` `bassboost` `nightcore` `vaporwave` `chipmunk` `8d` `soft` `party` `vocalcut` |
| `/loop [mode]` | `off` → `track` → `queue` (no arg = cycle) |
| `/autoplay [on\|off]` | fills the queue with similar tracks when it runs dry |
| `/shuffle` | shuffle the queue |
| `/remove <index>` | drop one entry |
| `/join` `/leave` | voice control |
| `/help` | command list |

The **Now Playing** message carries its own controls: pause, skip, previous, loop, autoplay, shuffle, volume −/+, a volume slider, a filter picker and **End Session**.

## Configuration

Everything lives in `src/env.js`. `.env` can override the node without touching code:

```ini
DISCORD_TOKEN=...
LAVALINK_HOST=lavalink.cloudewave.in
LAVALINK_PORT=2336
LAVALINK_PASSWORD=cloudewave.in
LAVALINK_SECURE=false
```

Bounds are constants in the same file: `maxQueue` (500), `maxPlaylistTracks` (200), `volumeMaxPercent` (500), `historyLimit` (50), `idleLeaveMs` (5 minutes alone in voice → the bot leaves).

## Layout

```
src/
  env.js      dotenv + config + limits
  player.js   Shoukaku wiring, per-guild queue, filters, autoplay
  ui.js       embeds and component rows
  index.js    client, slash commands, button/select handlers
```

## Notes

- Track progression is serialized per guild (`q.chain`), so a `TrackEndEvent` can never race a skip and start two tracks.
- Filters are always sent as a full object — Lavalink resets keys you leave out, so partial updates would wipe the volume whenever an EQ preset was applied.
- `.env` is gitignored; keep it that way.
