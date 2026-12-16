import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebhook, isValidDiscordWebhookUrl } from '../src/webhook.js';

test('isValidDiscordWebhookUrl accepts official Discord webhook URLs only', () => {
  assert.equal(isValidDiscordWebhookUrl('https://discord.com/api/webhooks/123456/secret-token'), true);
  assert.equal(isValidDiscordWebhookUrl('https://discordapp.com/api/webhooks/123456/secret-token'), true);
  assert.equal(isValidDiscordWebhookUrl('https://ptb.discord.com/api/webhooks/123456/secret-token'), true);
  assert.equal(isValidDiscordWebhookUrl('https://canary.discord.com/api/webhooks/123456/secret-token'), true);

  assert.equal(isValidDiscordWebhookUrl('http://discord.com/api/webhooks/123456/secret-token'), false);
  assert.equal(isValidDiscordWebhookUrl('https://evil.test/api/webhooks/123456/secret-token'), false);
  assert.equal(isValidDiscordWebhookUrl('http://127.0.0.1:8411/api/pause'), false);
  assert.equal(isValidDiscordWebhookUrl('https://discord.com/channels/123/456'), false);
  assert.equal(isValidDiscordWebhookUrl(''), false);
});

test('invalid webhook URL leaves webhook unconfigured and logs warning without fetching', async () => {
  const logs = [];
  let called = 0;
  const webhook = createWebhook({
    url: 'http://192.168.1.50/hook',
    log: (m, level) => logs.push({ m, level }),
    fetchImpl: async () => {
      called++;
      return new Response('', { status: 204 });
    },
  });
  assert.equal(webhook.configured, false);
  assert.ok(logs.some((l) => l.level === 'warn' && /DISCORD_WEBHOOK_URL/.test(l.m)));
  await webhook.sendKickstart({ gameName: 'Rust', streamer: 'shroud', viewers: 5000 });
  assert.equal(called, 0);
});

test('sendKickstart posts an amber embed when notifyKickstart is enabled and no-ops by default', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return new Response('', { status: 204 });
  };
  const quiet = createWebhook({ url: 'https://discord.com/api/webhooks/123/abc', fetchImpl });
  await quiet.sendKickstart({ gameName: 'Rust', streamer: 'shroud', viewers: 5000 });
  assert.equal(requests.length, 0);

  const webhook = createWebhook({
    url: 'https://discord.com/api/webhooks/123/abc',
    notifyKickstart: true,
    fetchImpl,
  });
  assert.equal(webhook.configured, true);
  await webhook.sendKickstart({
    gameName: 'Rust',
    boxArtURL: 'https://static-cdn.jtvnw.net/ttv-boxart/263490.jpg',
    streamer: 'shroud',
    displayName: 'Shroud',
    viewers: 5000,
  });
  assert.equal(requests.length, 1);
  const embed = requests[0].body.embeds[0];
  assert.equal(embed.color, 0xe3a84a);
  assert.match(embed.title, /Rust/);
  assert.match(embed.description, /https:\/\/www\.twitch\.tv\/shroud/);
  assert.match(embed.description, /https:\/\/www\.twitch\.tv\/drops\/campaigns/);
  assert.equal(embed.thumbnail.url, 'https://static-cdn.jtvnw.net/ttv-boxart/263490.jpg');
});

test('sendAutoStarted posts a green embed', async () => {
  const requests = [];
  const webhook = createWebhook({
    url: 'https://discord.com/api/webhooks/123/abc',
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response('', { status: 204 });
    },
  });
  await webhook.sendAutoStarted({ gameName: 'Rust', campaignName: 'Round 5', streamer: 'shroud' });
  assert.equal(requests.length, 1);
  const embed = requests[0].embeds[0];
  assert.equal(embed.color, 0x1f9d55);
  assert.match(embed.title, /Rust/);
  assert.match(embed.description, /Round 5/);
});

test('sendClaim respects notifyClaims flag', async () => {
  let count = 0;
  const fetchImpl = async () => {
    count++;
    return new Response('', { status: 204 });
  };
  const enabled = createWebhook({ url: 'https://discord.com/api/webhooks/123/abc', notifyClaims: true, fetchImpl });
  const disabled = createWebhook({ url: 'https://discord.com/api/webhooks/123/abc', notifyClaims: false, fetchImpl });

  await disabled.sendClaim({ game: 'Rust', campaign: 'Round 5', drop: 'Hoodie' });
  assert.equal(count, 0);
  await enabled.sendClaim({ game: 'Rust', campaign: 'Round 5', drop: 'Hoodie' });
  assert.equal(count, 1);
});

test('retries once on HTTP 429 and swallows background errors while sendTest throws', async () => {
  let attempts = 0;
  const retryWebhook = createWebhook({
    url: 'https://discord.com/api/webhooks/123/abc',
    notifyKickstart: true,
    fetchImpl: async () => {
      attempts++;
      if (attempts === 1) {
        return new Response(JSON.stringify({ retry_after: 0.01 }), { status: 429, headers: { 'content-type': 'application/json' } });
      }
      return new Response('', { status: 204 });
    },
  });
  await retryWebhook.sendKickstart({ gameName: 'Rust', streamer: 'shroud', viewers: 10 });
  assert.equal(attempts, 2);

  const logs = [];
  const failingWebhook = createWebhook({
    url: 'https://discord.com/api/webhooks/123/abc',
    notifyKickstart: true,
    log: (m, level) => logs.push({ m, level }),
    fetchImpl: async () => new Response('boom', { status: 500 }),
  });
  await failingWebhook.sendKickstart({ gameName: 'Rust', streamer: 'shroud', viewers: 10 });
  assert.ok(logs.some((l) => l.level === 'warn'));
  await assert.rejects(() => failingWebhook.sendTest(), /500/);
});

test('campaign alerts batch public listings and disable Discord mentions', async () => {
  const sent = [];
  const webhook = createWebhook({
    url: 'https://discord.com/api/webhooks/123/abc',
    fetchImpl: async (_, opts) => { sent.push(JSON.parse(opts.body)); return new Response(); },
  });
  await webhook.sendCampaigns([{ gameName: 'Example', name: '@everyone' }, { gameName: 'Beta', name: 'Weekend' }]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowed_mentions.parse, []);
  assert.match(sent[0].embeds[0].description, /Beta — Weekend/);
  assert.doesNotMatch(sent[0].embeds[0].description, /@everyone/);
});
