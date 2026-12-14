import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";
import { config } from "./env.js";
import { FILTER_PRESETS } from "./player.js";

const LOOP_LABEL = { off: "off", track: "track", queue: "queue" };

export function fmtClock(ms) {
  if (!ms || ms <= 0) return "0:00";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function volumeBar(volume) {
  const pct = Math.round(volume * 100);
  const filled = Math.round((pct / config.volumeMaxPercent) * 10);
  return `${"▰".repeat(filled)}${"▱".repeat(10 - filled)} ${pct}%`;
}

function progressBar(entry, position) {
  if (entry.isStream || !entry.length) return "● live";
  const ratio = Math.max(0, Math.min(1, position / entry.length));
  const filled = Math.round(ratio * 12);
  return `${"▬".repeat(filled)}${"🔘"}${"▬".repeat(12 - filled - 1)} ${fmtClock(position)} / ${fmtClock(entry.length)}`;
}

export function trackEmbed(entry, st) {
  const embed = new EmbedBuilder()
    .setColor(st.paused ? 0xfee75c : 0x5865f2)
    .setAuthor({ name: st.paused ? "Paused" : "Now Playing" })
    .setTitle(entry.title)
    .setURL(entry.uri ?? null)
    .setThumbnail(entry.artwork ?? null)
    .addFields(
      { name: "Progress", value: progressBar(entry, st.position), inline: false },
      { name: "Channel", value: entry.author || "—", inline: true },
      { name: "Requested by", value: entry.requester ?? "—", inline: true },
      { name: "Queued", value: `${st.queued} next`, inline: true },
      { name: "Loop", value: LOOP_LABEL[st.loop], inline: true },
      { name: "Autoplay", value: st.autoplay ? "on" : "off", inline: true },
      { name: "Filter", value: st.filter, inline: true },
      { name: "Volume", value: volumeBar(st.volume), inline: false },
    )
    .setFooter({ text: `source: ${entry.source}` });

  return embed;
}

export function playerRows(guildId, st) {
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("np:pause")
      .setLabel(st.paused ? "Resume" : "Pause")
      .setEmoji(st.paused ? "▶️" : "⏸️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("np:skip").setLabel("Skip").setEmoji("⏭️").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("np:prev").setLabel("Previous").setEmoji("⏮️").setStyle(ButtonStyle.Secondary),
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("np:loop")
      .setLabel(`Loop: ${LOOP_LABEL[st.loop]}`)
      .setEmoji("🔁")
      .setStyle(st.loop === "off" ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("np:auto")
      .setLabel("Autoplay")
      .setEmoji("🎛️")
      .setStyle(st.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("np:shuffle").setLabel("Shuffle").setEmoji("🔀").setStyle(ButtonStyle.Secondary),
  );

  const row3 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("np:voldown").setLabel("Vol −").setEmoji("🔉").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("np:volup").setLabel("Vol +").setEmoji("🔊").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("np:end").setLabel("End Session").setEmoji("⏹️").setStyle(ButtonStyle.Danger),
  );

  return [row1, row2, row3, volumeRow(guildId, st.volume), filterRow(guildId, st.filter)];
}

function volumeRow(guildId, volume) {
  const current = Math.round(volume * 100);
  const menu = new StringSelectMenuBuilder()
    .setCustomId("np:vol")
    .setPlaceholder(`Volume ${current}%`);

  for (let pct = 0; pct <= config.volumeMaxPercent; pct += 50) {
    menu.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(`${pct}%`)
        .setValue(String(pct))
        .setDefault(pct === Math.round(current / 50) * 50),
    );
  }

  return new ActionRowBuilder().addComponents(menu);
}

function filterRow(guildId, current) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId("np:filter")
    .setPlaceholder(`Filter: ${current}`);

  for (const name of Object.keys(FILTER_PRESETS)) {
    menu.addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel(name)
        .setValue(name)
        .setDefault(name === current),
    );
  }

  return new ActionRowBuilder().addComponents(menu);
}

export function queueEmbed(entries, total, page, pageSize) {
  const lines = entries.length
    ? entries.map((e) => `\`${String(e.index).padStart(2, "0")}\` [${e.track.title}](${e.track.uri ?? ""}) — \`${fmtClock(e.track.length)}\``)
    : ["nothing queued"];

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: `Queue · ${total} track${total === 1 ? "" : "s"}` })
    .setDescription(lines.join("\n"))
    .setFooter({ text: `page ${page}/${pages}` });
}
