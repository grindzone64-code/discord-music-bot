import { Connectors, LoadType, Shoukaku } from "shoukaku";
import { config } from "./env.js";

/**
 * Queue engine on top of Shoukaku (Lavalink v4).
 *
 * One queue object per guild. Track progression is serialized through
 * `q.chain` so a TrackEndEvent can never race an explicit skip/stop and
 * start two tracks at once.
 */

const LOOP_MODES = Object.freeze(["off", "track", "queue"]);

// Every filter the node supports, at neutral values. We always send the
// complete object: Lavalink treats missing keys as "reset", so partial
// updates would silently wipe the volume whenever an EQ preset went on.
const FILTER_DEFAULTS = Object.freeze({
  volume: 1,
  equalizer: [],
  karaoke: null,
  timescale: null,
  tremolo: null,
  vibrato: null,
  rotation: null,
  distortion: null,
  channelMix: null,
  lowPass: null,
});

export const FILTER_PRESETS = Object.freeze({
  clean: {},
  bassboost: {
    equalizer: [
      { band: 0, gain: 0.32 },
      { band: 1, gain: 0.28 },
      { band: 2, gain: 0.2 },
      { band: 3, gain: 0.12 },
      { band: 4, gain: 0.04 },
      { band: 5, gain: -0.04 },
      { band: 6, gain: -0.1 },
    ],
  },
  nightcore: { timescale: { speed: 1.2, pitch: 1.2, rate: 1 } },
  vaporwave: { timescale: { speed: 0.85, pitch: 0.85, rate: 1 } },
  chipmunk: { timescale: { speed: 1.4, pitch: 1.4, rate: 1 } },
  "8d": { rotation: { rotationHz: 0.18 } },
  soft: {
    lowPass: { smoothing: 0.6 },
    equalizer: [
      { band: 0, gain: -0.12 },
      { band: 1, gain: -0.08 },
      { band: 13, gain: 0.1 },
      { band: 14, gain: 0.14 },
    ],
  },
  party: {
    tremolo: { frequency: 3.2, depth: 0.35 },
    vibrato: { frequency: 2, depth: 0.2 },
  },
  vocalcut: { karaoke: { level: 1, monoLevel: 1, filterBand: 220, filterWidth: 2 } },
});

let shoukaku = null;
const queues = new Map();
let onNowPlaying = null;

export function init(client) {
  shoukaku = new Shoukaku(new Connectors.DiscordJS(client), [config.lavalink], {
    reconnectTries: 5,
    reconnectInterval: 5_000,
    restTimeout: 30,
    moveOnDisconnect: false,
    voiceConnectionTimeout: 20,
  });

  shoukaku.on("ready", (name, lavalinkResume) =>
    console.log(`[lavalink] ${name} ready${lavalinkResume ? " (resumed)" : ""}`),
  );
  shoukaku.on("close", (name, code, reason) =>
    console.warn(`[lavalink] ${name} closed: ${code} ${reason}`),
  );
  shoukaku.on("reconnecting", (name, left, interval) =>
    console.warn(`[lavalink] ${name} reconnecting, ${left} tries left in ${interval}ms`),
  );
  shoukaku.on("error", (name, err) => console.error(`[lavalink] ${name}: ${err.message}`));

  return shoukaku;
}

export function setNowPlayingHandler(fn) {
  onNowPlaying = fn;
}

function waitForNode() {
  const ready = shoukaku.getIdealNode();
  if (ready) return Promise.resolve(ready);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      shoukaku.off("ready", onReady);
      reject(new Error("lavalink node did not connect in time"));
    }, config.nodeWaitMs);

    function onReady() {
      const node = shoukaku.getIdealNode();
      if (!node) return;
      clearTimeout(timer);
      shoukaku.off("ready", onReady);
      resolve(node);
    }

    shoukaku.on("ready", onReady);
  });
}

function getQueue(guildId) {
  let q = queues.get(guildId);
  if (q) return q;

  q = {
    guildId,
    player: null,
    tracks: [],
    history: [],
    nowPlaying: null,
    volume: 1,
    filters: {},
    loop: "off",
    autoplay: false,
    stopping: false,
    ignoreLoop: false,
    chain: Promise.resolve(),
    textChannel: null,
    playerMessage: null,
    idleTimer: null,
  };

  queues.set(guildId, q);
  return q;
}

function toEntry(track, requester) {
  const info = track.info;
  return {
    id: info.identifier,
    encoded: track.encoded,
    title: info.title ?? "unknown title",
    uri: info.uri ?? null,
    length: info.length ?? 0,
    author: info.author ?? "unknown",
    artwork: info.artworkUrl ?? null,
    isStream: Boolean(info.isStream),
    source: info.sourceName ?? "unknown",
    requester: requester ?? null,
  };
}

function attach(q, player) {
  q.player = player;

  player.on("end", (data) => {
    // "replaced" is our own playTrack; "cleanup" is the player being torn down.
    if (data.reason === "replaced" || data.reason === "cleanup") return;
    if (q.stopping) {
      q.stopping = false;
      q.nowPlaying = null;
      return;
    }
    if (!q.nowPlaying) return;
    advance(q.guildId);
  });

  player.on("stuck", (data) => console.warn(`[player] track stuck after ${data.thresholdMs}ms`));
  player.on("exception", (data) =>
    console.error(`[player] track error: ${data.exception?.message ?? "unknown"}`),
  );
  player.on("closed", (data) => console.warn(`[player] voice closed: ${data.code} ${data.reason}`));
}

async function applyFilters(q) {
  if (!q.player) return;
  try {
    await q.player.setFilters({ ...FILTER_DEFAULTS, ...q.filters, volume: q.volume });
  } catch (err) {
    console.error(`[player] filters: ${err.message}`);
  }
}

function armIdle(q) {
  clearIdle(q);
  q.idleTimer = setTimeout(() => {
    const current = queues.get(q.guildId);
    if (!current || current.nowPlaying) return;
    const channel = current.textChannel;
    leave(q.guildId)
      .then(() => channel?.send("nothing queued for 5 minutes — left the voice channel"))
      .catch(() => {});
  }, config.idleLeaveMs);
}

function clearIdle(q) {
  if (!q.idleTimer) return;
  clearTimeout(q.idleTimer);
  q.idleTimer = null;
}

async function start(q, entry) {
  if (!q.player) return;
  q.stopping = false;
  q.nowPlaying = entry;
  clearIdle(q);

  await q.player.playTrack({
    track: { encoded: entry.encoded, userData: { requester: entry.requester } },
  });

  if (onNowPlaying) {
    try {
      onNowPlaying(q, entry);
    } catch (err) {
      console.error(`[player] now-playing handler: ${err.message}`);
    }
  }
}

async function related(q, from) {
  if (!from) return null;
  try {
    const { tracks } = await resolveQuery(`${from.title} ${from.author}`.trim());
    const candidates = tracks.filter((t) => t.info.identifier !== from.id).slice(0, 5);
    if (!candidates.length) return null;
    return toEntry(candidates[Math.floor(Math.random() * candidates.length)], "autoplay");
  } catch {
    return null;
  }
}

async function step(q) {
  if (!q.player) return;

  const ignoreLoop = q.ignoreLoop;
  q.ignoreLoop = false;
  const finished = q.nowPlaying;

  if (finished && q.loop !== "track") {
    q.history.push(finished);
    if (q.history.length > config.historyLimit) q.history.shift();
  }

  if (!ignoreLoop && q.loop === "track" && finished) {
    await start(q, finished);
    return;
  }

  if (!q.tracks.length && q.loop === "queue" && q.history.length) {
    q.tracks = q.history.slice();
    q.history = [];
  }

  let next = q.tracks.shift() ?? null;
  if (!next && q.autoplay) next = await related(q, finished);

  if (!next) {
    q.nowPlaying = null;
    armIdle(q);
    return;
  }

  await start(q, next);
}

function advance(guildId) {
  const q = queues.get(guildId);
  if (!q) return Promise.resolve();
  q.chain = q.chain
    .then(() => step(q))
    .catch((err) => console.error(`[player] advance: ${err.message}`));
  return q.chain;
}

export async function resolveQuery(query) {
  const node = await waitForNode();
  const trimmed = query.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);
  const isPrefix = /^(ytsearch|ytmsearch|scsearch|amsearch|spsearch|btsearch|vxsearch):/i.test(trimmed);
  const identifier = isUrl || isPrefix ? trimmed : `ytsearch:${trimmed}`;

  const res = await node.rest.resolve(identifier);
  if (!res) throw new Error("lavalink returned no response");

  switch (res.loadType) {
    case LoadType.TRACK:
      return { tracks: [res.data], playlist: null };
    case LoadType.SEARCH:
      return { tracks: res.data, playlist: null };
    case LoadType.PLAYLIST:
      return { tracks: res.data.tracks ?? [], playlist: res.data.info?.name ?? "playlist" };
    case LoadType.ERROR:
      throw new Error(res.data?.message ?? res.data?.cause ?? "lavalink could not load that");
    case LoadType.EMPTY:
    default:
      return { tracks: [], playlist: null };
  }
}

export async function ensurePlayer(guild, voiceChannel) {
  const q = getQueue(guild.id);
  const conn = shoukaku.connections.get(guild.id);
  const hasPlayer = shoukaku.players.has(guild.id);

  // Wrong channel, or a connection whose player vanished — start clean.
  const stale = conn && (conn.channelId !== voiceChannel.id || !hasPlayer);
  if (stale) {
    await shoukaku.leaveVoiceChannel(guild.id).catch(() => {});
    q.player = null;
  }

  if (!shoukaku.players.has(guild.id)) {
    const player = await shoukaku.joinVoiceChannel({
      guildId: guild.id,
      shardId: guild.shardId ?? 0,
      channelId: voiceChannel.id,
      deaf: true,
    });
    attach(q, player);
    await applyFilters(q);
  } else if (!q.player) {
    attach(q, shoukaku.players.get(guild.id));
    await applyFilters(q);
  }

  return q;
}

export async function enqueue(guild, voiceChannel, query, textChannel, requester) {
  const q = await ensurePlayer(guild, voiceChannel);
  if (textChannel) q.textChannel = textChannel;

  const { tracks, playlist } = await resolveQuery(query);
  const room = config.maxQueue - q.tracks.length;
  const entries = tracks
    .slice(0, Math.min(config.maxPlaylistTracks, Math.max(0, room)))
    .map((t) => toEntry(t, requester));

  q.tracks.push(...entries);

  if (!q.nowPlaying) await advance(guild.id);

  return {
    added: entries.length,
    refused: tracks.length - entries.length,
    playlist,
    first: entries[0] ?? null,
    queued: q.tracks.length,
    total: tracks.length,
  };
}

export function status(guildId) {
  const q = queues.get(guildId);
  if (!q?.nowPlaying) return null;
  return {
    nowPlaying: q.nowPlaying,
    queued: q.tracks.length,
    history: q.history.length,
    volume: q.volume,
    loop: q.loop,
    autoplay: q.autoplay,
    paused: Boolean(q.player?.paused),
    position: q.player?.position ?? 0,
    filter: activeFilter(q),
  };
}

export function isPaused(guildId) {
  return Boolean(queues.get(guildId)?.player?.paused);
}

export function queueSlice(guildId, offset = 0, limit = config.queuePageSize) {
  const q = queues.get(guildId);
  if (!q) return { items: [], total: 0 };
  return {
    items: q.tracks.slice(offset, offset + limit).map((t, i) => ({ index: offset + i + 1, track: t })),
    total: q.tracks.length,
  };
}

export function skip(guildId) {
  const q = queues.get(guildId);
  if (!q?.nowPlaying || !q.player) return null;
  const current = q.nowPlaying;
  q.ignoreLoop = true;
  q.player.stopTrack().catch((err) => console.error(`[player] skip: ${err.message}`));
  return current;
}

export function previous(guildId) {
  const q = queues.get(guildId);
  if (!q?.history.length) return null;
  const prev = q.history.pop();
  q.tracks.unshift(prev);
  q.ignoreLoop = true;

  if (q.nowPlaying && q.player) {
    q.player.stopTrack().catch((err) => console.error(`[player] prev: ${err.message}`));
  } else {
    advance(guildId);
  }
  return prev;
}

export async function stop(guildId) {
  const q = queues.get(guildId);
  if (!q) return false;

  const hadTrack = Boolean(q.nowPlaying);
  q.tracks = [];
  q.history = [];
  q.nowPlaying = null;
  q.ignoreLoop = true;

  if (q.player) {
    if (hadTrack) q.stopping = true;
    await q.player.stopTrack().catch(() => {});
  }
  armIdle(q);
  return true;
}

export async function pause(guildId) {
  const q = queues.get(guildId);
  if (!q?.nowPlaying || !q.player || q.player.paused) return false;
  await q.player.setPaused(true);
  return true;
}

export async function resume(guildId) {
  const q = queues.get(guildId);
  if (!q?.nowPlaying || !q.player || !q.player.paused) return false;
  await q.player.setPaused(false);
  return true;
}

export async function setVolume(guildId, percent) {
  const q = queues.get(guildId);
  if (!q) return null;
  const pct = Math.min(config.volumeMaxPercent, Math.max(0, Math.round(percent)));
  q.volume = pct / 100;
  await applyFilters(q);
  return pct;
}

export async function setFilter(guildId, name) {
  const q = queues.get(guildId);
  if (!q || !(name in FILTER_PRESETS)) return null;
  q.filters = { ...FILTER_PRESETS[name] };
  await applyFilters(q);
  return name;
}

export async function seek(guildId, positionMs) {
  const q = queues.get(guildId);
  if (!q?.nowPlaying || !q.player) return null;
  const ceiling = q.nowPlaying.isStream ? Number.MAX_SAFE_INTEGER : q.nowPlaying.length;
  const target = Math.max(0, Math.min(Math.round(positionMs), ceiling));
  await q.player.seekTo(target);
  return target;
}

export function shuffle(guildId) {
  const q = queues.get(guildId);
  if (!q?.tracks.length) return 0;
  for (let i = q.tracks.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [q.tracks[i], q.tracks[j]] = [q.tracks[j], q.tracks[i]];
  }
  return q.tracks.length;
}

export function removeAt(guildId, oneBasedIndex) {
  const q = queues.get(guildId);
  if (!q) return null;
  const idx = oneBasedIndex - 1;
  if (idx < 0 || idx >= q.tracks.length) return null;
  return q.tracks.splice(idx, 1)[0];
}

export function toggleLoop(guildId) {
  const q = queues.get(guildId);
  if (!q) return null;
  q.loop = LOOP_MODES[(LOOP_MODES.indexOf(q.loop) + 1) % LOOP_MODES.length];
  return q.loop;
}

export function setLoop(guildId, mode) {
  const q = queues.get(guildId);
  if (!q || !LOOP_MODES.includes(mode)) return null;
  q.loop = mode;
  return q.loop;
}

export function toggleAutoplay(guildId, force) {
  const q = queues.get(guildId);
  if (!q) return null;
  q.autoplay = typeof force === "boolean" ? force : !q.autoplay;
  return q.autoplay;
}

export async function leave(guildId) {
  const q = queues.get(guildId);
  if (q) clearIdle(q);
  queues.delete(guildId);
  if (shoukaku) await shoukaku.leaveVoiceChannel(guildId).catch(() => {});
}

export function setPlayerMessage(guildId, message) {
  const q = queues.get(guildId);
  if (q) q.playerMessage = message;
}

export function getPlayerMessage(guildId) {
  return queues.get(guildId)?.playerMessage ?? null;
}

function activeFilter(q) {
  const current = JSON.stringify(q.filters);
  for (const [name, preset] of Object.entries(FILTER_PRESETS)) {
    if (JSON.stringify(preset) === current) return name;
  }
  return "custom";
}
