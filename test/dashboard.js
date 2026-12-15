// Run the real dashboard script in Chromium with a controlled stream of server events.
import { chromium } from 'playwright';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route('**/*', (route) => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.stream = this; } };
  });
  await page.goto('http://dashboard.test/');
  await page.evaluate(async () => {
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const game = (id) => document.querySelector('[data-id="' + id + '"]');
    const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const input = (id) => game(id).querySelector('input');
    const now = Date.now();
    const listing = { name: 'Festival', start: now + 60_000, end: now + 3_600_000, upcoming: true,
      drops: [{ name: 'Bonus', minutes: 0, subs: 2 }] };
    const campaign = { name: 'Campaign', endAt: new Date(now + 900_000).toISOString(),
      farmable: false, drops: [{ name: 'Reward', current: 10, required: 60 }] };
    const snapshot = {
      phase: 'idle', campaignsRefused: true, catalog: { status: 'ready', checkedAt: now },
      lastInventoryRefresh: now, log: [], farmOrder: 'ending', gamesRevision: 0,
      games: [
        { id: '1', name: 'Alpha', campaigns: [campaign], listings: [] },
        { id: '2', name: 'Beta', campaigns: [{ ...campaign, farmable: true }], listings: [listing] },
      ],
    };
    const fire = () => window.stream.onmessage({ data: JSON.stringify(snapshot) });
    const writes = [];
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    window.fetch = async (url, opts) => {
      check(url === '/api/games', 'unexpected URL');
      writes.push(JSON.parse(opts.body).games.map((g) => g.id));
      if (writes.length === 1) await pending;
      return { ok: true, json: async () => ({ ok: true, gamesRevision: writes.length }) };
    };
    fire();
    const second = input('2');
    input('1').click();
    fire();
    check(second.isConnected, 'second checkbox moved during rapid selections');
    second.focus();
    second.click();
    check(writes.length === 1, 'overlapping saves');
    release();
    await tick(0);
    check(writes.length === 2 && writes[1].join() === '1,2', 'lost first selection');
    snapshot.games[0].priority = 0;
    snapshot.gamesRevision = 1;
    fire();
    await tick(700);
    check(input('2').checked, 'stale event reverted choice');
    snapshot.games[1].priority = 1;
    snapshot.gamesRevision = 2;
    fire();
    check(document.activeElement === input('2'), 'lost checkbox focus');
    check(game('1').textContent.includes('15 min left'), 'wrong deadline');
    check(game('2').textContent.includes('1. Beta'), 'unfinishable campaign ranked first');
    check(game('2').textContent.includes('1 upcoming') && game('2').textContent.includes('2 subs'), 'listing missing');
    check(game('2').querySelectorAll('.bar').length === 1, 'public reward shown as personal progress');
    const sources = () => document.querySelector('.sources').textContent;
    check(sources().includes('DropsAlerts') && sources().includes('Twitch inventory'), 'missing separate sources');
    check(!sources().includes('unavailable'), 'irrelevant refusal shown when catalogue is healthy');
    snapshot.catalog.status = 'cached';
    snapshot.inventoryError = true;
    campaign.drops.push({ id: 'public', name: 'Cat', minutes: 45, publicOnly: true });
    fire();
    check(sources().includes('cached') && sources().includes('last sync'), 'missing cache or inventory warning');
    check(game('1').textContent.includes('45 min') && game('1').querySelectorAll('.bar').length === 1, 'public reward given progress');
    snapshot.catalog.status = 'unavailable';
    fire();
    check(sources().includes('Twitch campaigns'), 'missing fallback status');
  });
  console.log('Dashboard checks passed.');
} finally {
  await browser.close();
}
