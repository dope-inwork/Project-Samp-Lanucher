// Builds the Discord moderation messages (ban / warn / kick). Needs discord.js.
const path = require('path');
const D = require('discord.js');

const TYPES = {
  ban:  { color: 0xe0192e, icon: '🔴', head: 'Ban Information',  by: 'Banned By', extra: 'Duration', file: 'banned.png' },
  warn: { color: 0xf5b942, icon: '🟠', head: 'Warn Information', by: 'Warned By', extra: 'Warnings', file: 'warned.png' },
  kick: { color: 0xf0c000, icon: '🟡', head: 'Kick Information', by: 'Kicked By', extra: null,       file: 'kicked.png' }
};

function buildModMessage(ev, link, user, serverName) {
  const t = TYPES[ev.type];
  const esc = s => D.escapeMarkdown(String(s || '-'));
  const code = s => '`' + String(s).replace(/`/g, "'") + '`';
  const lines = [
    '👤 **User Information**',
    '↳ **Discord ID:** ' + (link ? code(link.id) : 'Not linked'),
    '↳ **Username:** ' + esc((user && user.username) || (link && link.username) || 'Unknown'),
    '↳ **In-game:** ' + code(ev.ingame),
    '↳ **Tag:** ' + (link ? '<@' + link.id + '>' : 'Not linked'),
    '',
    t.icon + ' **' + t.head + '**',
    '↳ **Reason:** ' + esc(ev.reason)
  ];
  if (t.extra && ev.extra) lines.push('↳ **' + t.extra + ':** ' + esc(ev.extra));
  lines.push('↳ **' + t.by + ':** ' + esc(ev.by));

  const embed = new D.EmbedBuilder()
    .setColor(t.color)
    .setTitle('➡ ' + serverName)
    .setDescription(lines.join('\n'))
    .setImage('attachment://' + t.file)
    .setFooter({ text: serverName + ' Moderation System' })
    .setTimestamp();
  if (user && user.displayAvatarURL) embed.setThumbnail(user.displayAvatarURL({ size: 128 }));
  return { embeds: [embed], files: [new D.AttachmentBuilder(path.join(__dirname, 'assets', t.file))], allowedMentions: { parse: [] } };
}
module.exports = { buildModMessage, TYPES };
