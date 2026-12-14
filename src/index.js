import "./env.js";
import {
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  SlashCommandBuilder,
} from "discord.js";
import { config } from "./env.js";
import * as music from "./player.js";
import { FILTER_PRESETS } from "./player.js";
import { fmtClock, playerRows, queueEmbed, trackEmbed, volumeBar } from "./ui.js";

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

music.init(client);

const LOOP_CHOICES = ["off", "track", "queue"].map((name) => ({ name, value: name }));
const FILTER_CHOICES = Object.keys(FILTER_PRESETS).map((name) => ({ name, value: name }));

const commands = [
  new SlashCommandBuilder()
    .setName("play")
    .setDescription("Queue a track, playlist or search")
    .addStringOption((o) => o.setName("query").setDescription("URL or search text").setRequired(true)),
  new SlashCommandBuilder().setName("pause").setDescription("Pause playback"),
  new SlashCommandBuilder().setName("resume").setDescription("Resume playback"),
  new SlashCommandBuilder().setName("skip").setDescription("Skip the current track"),
  new SlashCommandBuilder().setName("previous").setDescription("Go back to the previous track"),
  new SlashCommandBuilder().setName("stop").setDescription("Stop playback and clear the queue"),
  new SlashCommandBuilder().setName("queue").setDescription("Show the queue")
    .addIntegerOption((o) => o.setName("page").setDescription("Page number").setMinValue(1)),
  new SlashCommandBuilder().setName("nowplaying").setDescription("What is playing right now"),
  new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Jump to a position in the current track")
    .addStringOption((o) => o.setName("time").setDescription("90 · 1:30 · 1:02:03").setRequired(true)),
  new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Set volume")
    .addIntegerOption((o) =>
      o.setName("percent").setDescription(`0-${config.volumeMaxPercent}`).setRequired(true)
        .setMinValue(0).setMaxValue(config.volumeMaxPercent),
    ),
  new SlashCommandBuilder()
    .setName("filter")
    .setDescription("Apply an audio filter")
    .addStringOption((o) => o.setName("preset").setDescription("Filter preset").setRequired(true).addChoices(...FILTER_CHOICES)),
  new SlashCommandBuilder()
    .setName("loop")
    .setDescription("Set loop mode")
    .addStringOption((o) => o.setName("mode").setDescription("Loop mode").addChoices(...LOOP_CHOICES)),
  new SlashCommandBuilder()
    .setName("autoplay")
    .setDescription("Toggle autoplay of similar tracks")
    .addStringOption((o) => o.setName("state").setDescription("on or off").addChoices(
      { name: "on", value: "on" },
      { name: "off", value: "off" },
    )),
  new SlashCommandBuilder().setName("shuffle").setDescription("Shuffle the queue"),
  new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Remove one track from the queue")
    .addIntegerOption((o) => o.setName("index").setDescription("Position in the queue").setRequired(true).setMinValue(1)),
  new SlashCommandBuilder().setName("join").setDescription("Join your voice channel"),
  new SlashCommandBuilder().setName("leave").setDescription("Leave voice and clear everything"),
  new SlashCommandBuilder().setName("help").setDescription("Command list"),
].map((c) => c.toJSON());

function parseTime(input) {
  const parts = String(input).trim().split(":");
  if (parts.length > 3) return null;
  let seconds = 0;
  for (const part of parts) {
    const piece = part.trim();
    if (!/^\d+$/.test(piece)) return null;
    seconds = seconds * 60 + Number(piece);
  }
  return seconds * 1000;
}

function endedEmbed() {
  return new EmbedBuilder()
    .setColor(0xed4245)
    .setAuthor({ name: "Session Ended" })
    .setDescription("queue cleared · left voice");
}

async function refreshPlayer(message, guildId) {
  const st = music.status(guildId);
  if (!st || !message) return;
  await message
    .edit({ embeds: [trackEmbed(st.nowPlaying, st)], components: playerRows(guildId, st) })
    .catch(() => {});
}

// After a skip/stop the next track may or may not exist; give the queue a
// moment to settle, then retire the control panel if nothing is playing.
async function settlePlayer(guildId, message) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (music.status(guildId)) return;
  const target = message ?? music.getPlayerMessage(guildId);
  if (!target) return;
  await target
    .edit({
      embeds: [
        new EmbedBuilder()
          .setColor(0x95a5a6)
          .setAuthor({ name: "Queue Finished" })
          .setDescription("nothing left to play"),
      ],
      components: [],
    })
    .catch(() => {});
}

music.setNowPlayingHandler(async (q, entry) => {
  if (!q.textChannel) return;
  const previous = music.getPlayerMessage(q.guildId);
  if (previous) await previous.edit({ components: [] }).catch(() => {});

  const st = music.status(q.guildId);
  if (!st) return;

  try {
    const msg = await q.textChannel.send({
      embeds: [trackEmbed(entry, st)],
      components: playerRows(q.guildId, st),
    });
    music.setPlayerMessage(q.guildId, msg);
  } catch (err) {
    console.error(`[ui] now-playing: ${err.message}`);
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.inGuild()) {
    await interaction.reply({ content: "server only", flags: 64 }).catch(() => {});
    return;
  }

  const guildId = interaction.guildId;
  const voiceOf = (member) => member?.voice?.channel ?? null;

  // ── player component interactions ──────────────────────────────────────
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith("np:")) {
    await interaction.deferReply({ flags: 64 }).catch(() => {});
    const value = interaction.values[0];

    try {
      if (interaction.customId === "np:vol") {
        const pct = await music.setVolume(guildId, Number(value));
        await interaction.editReply(`volume ${volumeBar(pct / 100)}`);
      } else if (interaction.customId === "np:filter") {
        await music.setFilter(guildId, value);
        await interaction.editReply(`filter: **${value}**`);
      } else {
        await interaction.editReply("unknown control");
      }
      await refreshPlayer(interaction.message, guildId);
    } catch (err) {
      console.error(`[select] ${err.message}`);
      await interaction.editReply(`error: ${err.message}`).catch(() => {});
    }
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith("np:")) {
    const action = interaction.customId.split(":")[1];
    const reply = (content) => interaction.reply({ content, flags: 64 });

    try {
      switch (action) {
        case "pause": {
          const paused = music.isPaused(guildId);
          if (paused) await music.resume(guildId);
          else await music.pause(guildId);
          await refreshPlayer(interaction.message, guildId);
          return reply(paused ? "resumed" : "paused");
        }
        case "skip": {
          const skipped = music.skip(guildId);
          if (!skipped) return reply("nothing playing");
          void settlePlayer(guildId, interaction.message);
          return reply(`skipped **${skipped.title}**`);
        }
        case "prev": {
          const prev = music.previous(guildId);
          if (!prev) return reply("no history");
          void settlePlayer(guildId, interaction.message);
          return reply(`back to **${prev.title}**`);
        }
        case "loop": {
          const mode = music.toggleLoop(guildId);
          if (mode === null) return reply("nothing playing");
          await refreshPlayer(interaction.message, guildId);
          return reply(`loop: **${mode}**`);
        }
        case "auto": {
          const on = music.toggleAutoplay(guildId);
          if (on === null) return reply("nothing playing");
          await refreshPlayer(interaction.message, guildId);
          return reply(`autoplay **${on ? "on" : "off"}**`);
        }
        case "shuffle": {
          const count = music.shuffle(guildId);
          return reply(count ? `shuffled ${count} tracks` : "queue is empty");
        }
        case "volup":
        case "voldown": {
          const st = music.status(guildId);
          if (!st) return reply("nothing playing");
          const next = Math.round(st.volume * 100) + (action === "volup" ? 50 : -50);
          const pct = await music.setVolume(guildId, next);
          await refreshPlayer(interaction.message, guildId);
          return reply(`volume ${volumeBar(pct / 100)}`);
        }
        case "end": {
          await music.leave(guildId);
          await interaction.message
            .edit({ embeds: [endedEmbed()], components: [] })
            .catch(() => {});
          return reply("session ended");
        }
        default:
          return reply("unknown control");
      }
    } catch (err) {
      console.error(`[button:${action}] ${err.message}`);
      return reply(`error: ${err.message}`);
    }
  }

  // ── slash commands ─────────────────────────────────────────────────────
  if (!interaction.isChatInputCommand()) return;

  const reply = async (content) => {
    if (interaction.deferred || interaction.replied) return interaction.editReply(content);
    return interaction.reply(content);
  };

  const voiceChannel = voiceOf(interaction.member);
  const id = guildId;

  try {
    switch (interaction.commandName) {
      case "help": {
        await reply(
          [
            "**music** `/play` `/pause` `/resume` `/skip` `/previous` `/stop` `/queue` `/nowplaying`",
            "**control** `/seek` `/volume` `/filter` `/loop` `/autoplay` `/shuffle` `/remove`",
            "**voice** `/join` `/leave`",
            "buttons: pause · skip · previous · loop · autoplay · shuffle · volume · filter · end session",
          ].join("\n"),
        );
        break;
      }

      case "join": {
        if (!voiceChannel) return await reply("join a voice channel first");
        await music.ensurePlayer(interaction.guild, voiceChannel);
        await reply(`joined **${voiceChannel.name}**`);
        break;
      }

      case "leave": {
        await music.leave(id);
        const panel = music.getPlayerMessage(id);
        if (panel) await panel.edit({ embeds: [endedEmbed()], components: [] }).catch(() => {});
        await reply("left voice");
        break;
      }

      case "play": {
        if (!voiceChannel) return await reply("join a voice channel first");
        await interaction.deferReply();
        const query = interaction.options.getString("query", true);
        const result = await music.enqueue(
          interaction.guild,
          voiceChannel,
          query,
          interaction.channel,
          interaction.user.username,
        );

        if (!result.added) {
          await interaction.editReply(`nothing found for **${query}**`);
          break;
        }

        const first = result.first;
        const lines = [`queued **${first.title}** (\`${fmtClock(first.length)}\`)`];
        if (result.playlist) lines.push(`playlist: **${result.playlist}** — ${result.added} tracks`);
        else if (result.added > 1) lines.push(`${result.added} tracks added`);
        if (result.refused > 0) lines.push(`${result.refused} dropped, queue is full`);
        lines.push(`queue length: **${result.queued}**`);
        await interaction.editReply(lines.join("\n"));
        break;
      }

      case "pause": {
        await reply((await music.pause(id)) ? "paused" : "nothing playing");
        break;
      }

      case "resume": {
        await reply((await music.resume(id)) ? "resumed" : "nothing paused");
        break;
      }

      case "skip": {
        const skipped = music.skip(id);
        if (!skipped) return await reply("nothing playing");
        void settlePlayer(id, music.getPlayerMessage(id));
        await reply(`skipped **${skipped.title}**`);
        break;
      }

      case "previous": {
        const prev = music.previous(id);
        if (!prev) return await reply("no history");
        void settlePlayer(id, music.getPlayerMessage(id));
        await reply(`back to **${prev.title}**`);
        break;
      }

      case "stop": {
        const stopped = await music.stop(id);
        if (!stopped) return await reply("nothing playing");
        void settlePlayer(id, music.getPlayerMessage(id));
        await reply("stopped · queue cleared");
        break;
      }

      case "queue": {
        const st = music.status(id);
        const page = interaction.options.getInteger("page") ?? 1;
        const pageSize = config.queuePageSize;
        const { items, total } = music.queueSlice(id, (page - 1) * pageSize, pageSize);

        if (!st && !total) return await reply("queue is empty");

        const embeds = [];
        if (st) embeds.push(trackEmbed(st.nowPlaying, st));
        if (total) embeds.push(queueEmbed(items, total, page, pageSize));
        await interaction.reply({ embeds });
        break;
      }

      case "nowplaying": {
        const st = music.status(id);
        if (!st) return await reply("nothing playing");
        await interaction.reply({ embeds: [trackEmbed(st.nowPlaying, st)] });
        break;
      }

      case "seek": {
        const st = music.status(id);
        if (!st) return await reply("nothing playing");
        const ms = parseTime(interaction.options.getString("time", true));
        if (ms === null) return await reply("use `90`, `1:30` or `1:02:03`");
        const target = await music.seek(id, ms);
        await reply(`seeked to \`${fmtClock(target)}\``);
        break;
      }

      case "volume": {
        const pct = await music.setVolume(id, interaction.options.getInteger("percent", true));
        if (pct === null) return await reply("nothing playing");
        await reply(`volume ${volumeBar(pct / 100)}`);
        break;
      }

      case "filter": {
        const preset = interaction.options.getString("preset", true);
        const applied = await music.setFilter(id, preset);
        if (applied === null) return await reply("unknown filter");
        await reply(`filter: **${applied}**`);
        break;
      }

      case "loop": {
        const requested = interaction.options.getString("mode");
        const mode = requested ? music.setLoop(id, requested) : music.toggleLoop(id);
        if (mode === null) return await reply("nothing playing");
        await reply(`loop: **${mode}**`);
        break;
      }

      case "autoplay": {
        const requested = interaction.options.getString("state");
        const force = requested === null ? undefined : requested === "on";
        const on = music.toggleAutoplay(id, force);
        if (on === null) return await reply("nothing playing");
        await reply(`autoplay **${on ? "on" : "off"}**`);
        break;
      }

      case "shuffle": {
        const count = music.shuffle(id);
        await reply(count ? `shuffled ${count} tracks` : "queue is empty");
        break;
      }

      case "remove": {
        const index = interaction.options.getInteger("index", true);
        const removed = music.removeAt(id, index);
        if (!removed) return await reply(`no track at position ${index}`);
        await reply(`removed **${removed.title}**`);
        break;
      }
    }
  } catch (err) {
    console.error(`[cmd:${interaction.commandName}] ${err.message}`);
    await reply(`error: ${err.message}`).catch(() => {});
  }
});

client.on("error", (err) => console.error(`[bot] ${err.message}`));

client.once("clientReady", async () => {
  console.log(`[bot] ${client.user.tag} online`);
  try {
    const registered = await client.application.commands.set(commands);
    console.log(`[bot] ${registered.size} slash commands registered`);
  } catch (err) {
    console.error(`[bot] command registration failed: ${err.message}`);
  }
});

if (!config.token) {
  console.error("DISCORD_TOKEN missing in .env");
  process.exit(1);
}

client.login(config.token).catch((err) => {
  console.error(`[bot] login failed: ${err.message}`);
  process.exit(1);
});
