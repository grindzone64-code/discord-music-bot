import "dotenv/config";

// Lavalink v4 endpoint (cloudewave). Values here are the working defaults;
// .env can override any of them without touching code.
const host = process.env.LAVALINK_HOST || "lavalink.cloudewave.in";
const port = Number.parseInt(process.env.LAVALINK_PORT ?? "2336", 10);

export const config = {
  token: process.env.DISCORD_TOKEN ?? "",
  prefix: process.env.PREFIX || "!",

  // Shoukaku's NodeOption calls the credential `auth`, not `password`.
  lavalink: {
    name: "cloudewave",
    url: `${host}:${port}`,
    auth: process.env.LAVALINK_PASSWORD || "cloudewave.in",
    secure: process.env.LAVALINK_SECURE === "true",
  },

  // Bounds — nothing in this bot loops or grows without a ceiling.
  maxQueue: 500,
  maxPlaylistTracks: 200,
  volumeMaxPercent: 500, // Lavalink filter volume tops out at 5.0
  historyLimit: 50,
  queuePageSize: 10,
  idleLeaveMs: 5 * 60_000, // leave voice after this long with nothing to play
  nodeWaitMs: 20_000, // how long to wait for the Lavalink node to connect
};
