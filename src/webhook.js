// Sends Discord webhook notifications using Node's built-in fetch (zero dependencies).
// Only official Discord webhook URLs are accepted; background sends never throw into the farmer loop.

const DISCORD_WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+(?:\?.*)?$/;
const TIMEOUT_MS = 10_000;
const MAX_RETRY_MS = 5_000;

export function isValidDiscordWebhookUrl(url) {
  return typeof url === 'string' && DISCORD_WEBHOOK_RE.test(url.trim());
}

export function createWebhook({ url = '', notifyClaims = true, notifyKickstart = false, log = () => {}, fetchImpl = fetch } = {}) {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  const configured = isValidDiscordWebhookUrl(trimmed);
  if (trimmed && !configured) {
    log('Ignoring invalid DISCORD_WEBHOOK_URL (must be an https://discord.com/api/webhooks/... URL).', 'warn');
  }

  async function post(payload, { strict = false } = {}) {
    if (!configured) {
      if (strict) throw new Error('DISCORD_WEBHOOK_URL is not configured');
      return false;
    }
    const sendOnce = () =>
      fetchImpl(trimmed, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

    try {
      let res = await sendOnce();
      if (res.status === 429) {
        const data = await res.json().catch(() => ({}));
        const waitMs = Math.min(Math.max(Number(data.retry_after || 1) * 1000, 10), MAX_RETRY_MS);
        await new Promise((r) => setTimeout(r, waitMs));
        res = await sendOnce();
      }
      if (!res.ok) throw new Error(`Discord webhook returned HTTP ${res.status}`);
      return true;
    } catch (err) {
      if (strict) throw err;
      log(`Discord webhook failed: ${err.message}`, 'warn');
      return false;
    }
  }

  return {
    get configured() {
      return configured;
    },

    async sendKickstart({ gameName, boxArtURL, streamer, displayName, viewers } = {}) {
      if (!notifyKickstart) return false;
      const channelName = displayName || streamer;
      const streamUrl = `https://www.twitch.tv/${encodeURIComponent(streamer)}`;
      const viewerNote = viewers ? ` (${viewers.toLocaleString()} viewers)` : '';
      const embed = {
        title: `Possible Drops for ${gameName} — verify on Twitch`,
        color: 0xe3a84a,
        description: [
          `Streams tagged \`DropsEnabled\` are live for **${gameName}** (note: some streamers leave this tag on even without an active event).`,
          '',
          `1. Check [Twitch Drops Campaigns](https://www.twitch.tv/drops/campaigns) to verify there is an active campaign for **${gameName}** and your account is linked.`,
          `2. If active, open **[${channelName}](${streamUrl})**${viewerNote} in your normal browser or Twitch app for ~1–2 minutes until progress appears in Inventory.`,
          `3. Close the stream and click **Refresh now** on the Drops Farmer dashboard — it will take over 24/7.`,
        ].join('\n'),
        timestamp: new Date().toISOString(),
      };
      if (typeof boxArtURL === 'string' && /^https:\/\//.test(boxArtURL) && !boxArtURL.includes('{width}')) {
        embed.thumbnail = { url: boxArtURL };
      }
      return post({ embeds: [embed] });
    },

    async sendAutoStarted({ gameName, boxArtURL, campaignName, streamer } = {}) {
      const streamUrl = streamer ? `https://www.twitch.tv/${encodeURIComponent(streamer)}` : null;
      const embed = {
        title: `Auto-started farming ${gameName}`,
        color: 0x1f9d55,
        description: [
          campaignName ? `Picked up **${campaignName}** automatically from Inventory.` : `Picked up **${gameName}** automatically from Inventory.`,
          streamUrl ? `Currently watching **[${streamer}](${streamUrl})**.` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        timestamp: new Date().toISOString(),
      };
      if (boxArtURL) embed.thumbnail = { url: boxArtURL };
      return post({ embeds: [embed] });
    },

    async sendClaim({ game, campaign, drop, image } = {}) {
      if (!notifyClaims) return false;
      const embed = {
        title: `Drop claimed: ${drop}`,
        color: 0x1f9d55,
        description: campaign ? `**${game}** · ${campaign}` : `**${game}**`,
        timestamp: new Date().toISOString(),
      };
      if (image) embed.thumbnail = { url: image };
      return post({ embeds: [embed] });
    },

    async sendCampaigns(campaigns) {
      // Names come from a public feed. Keep mentions and links out of the message.
      const plain = (s) => s.replace(/[^\p{L}\p{N} ()+-]/gu, ' ').slice(0, 80);
      const lines = campaigns.slice(0, 10).map((c) => `${plain(c.gameName)} — ${plain(c.name)}`);
      if (campaigns.length > lines.length) lines.push(`Plus ${campaigns.length - lines.length} more`);
      return post({
        allowed_mentions: { parse: [] },
        embeds: [{ title: 'New campaigns on DropsAlerts', description: lines.join('\n'),
          url: 'https://www.twitch.tv/drops/campaigns', color: 0x7c4dff }],
      });
    },

    async sendTest() {
      return post(
        {
          embeds: [
            {
              title: 'Drops Farmer — Discord webhook connected',
              color: 0x7c4dff,
              description: 'Test notification succeeded. You will receive alerts here when a selected game needs a manual kickstart.',
              timestamp: new Date().toISOString(),
            },
          ],
        },
        { strict: true },
      );
    },
  };
}
