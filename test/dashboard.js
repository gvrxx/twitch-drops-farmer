// Run the real dashboard script in Chromium with a controlled stream of server events.
import { chromium } from 'playwright';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const browser = await chromium.launch({ args: process.platform === 'darwin' ? ['--in-process-gpu'] : [] });
try {
  const page = await browser.newPage({ deviceScaleFactor: 2 });
  await page.route('**/*', (route) => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  const cdn = 'https://static-cdn.jtvnw.net/ttv-boxart/';
  await page.route(cdn + '**', (route) => {
    const url = route.request().url();
    if (url.includes('missing-240x320')) return route.abort();
    const [, w, h] = url.match(/-(\d+)x(\d+)\.jpg/) ?? [];
    return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>` });
  });
  await page.addInitScript(() => {
    window.EventSource = class { constructor() { window.stream = this; } };
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('http://dashboard.test/');
  const themeButton = (name) => page.getByRole('button', { name: name + ' theme', exact: true });
  async function checkTheme(choice, expected) {
    // The browser delivers changes to prefers-color-scheme on the next rendering cycle.
    await page.waitForFunction((scheme) => getComputedStyle(document.documentElement).colorScheme === scheme,
      expected, { timeout: 2000 });
    if (await themeButton(choice).getAttribute('aria-pressed') !== 'true') throw new Error(choice + ' theme not marked active');
  }
  await checkTheme('Dark', 'dark');
  await themeButton('Light').click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.reload();
  await checkTheme('Light', 'light');
  await themeButton('System').click();
  await checkTheme('System', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await checkTheme('System', 'light');
  await themeButton('Dark').press('Enter');
  await page.reload();
  await checkTheme('Dark', 'dark');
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
    window.gameWrites = writes;
    window.fireSnapshot = fire;
    window.sample = snapshot;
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
    check(game('1').querySelector('.urgent')?.textContent === '15 min left', 'wrong deadline');
    snapshot.history = { watch: [], watchedMinutes: 122, claims: [], since: now,
      claimTimes: [...Array(55).fill(now), now - 3 * 86400000] };
    fire();
    const stat = (id) => document.getElementById(id).textContent;
    check(stat('today') === '55' && stat('watched') === '2 h 2 min', 'wrong claim or watch statistics');
    check(stat('remaining') === '2', 'public reward counted in remaining drops');
    check(game('2').textContent.includes('1. Beta'), 'unfinishable campaign ranked first');
    check(game('2').textContent.includes('1 upcoming') && game('2').textContent.includes('2 subs'), 'listing missing');
    check(game('2').querySelectorAll('.bar').length === 1, 'public reward shown as personal progress');
    const disclosure = (id) => game(id).querySelector('[data-act="collapse"]');
    check(!game('2').textContent.includes('Hide drops'), 'old button remains');
    game('2').querySelector('img').click();
    check(disclosure('2')?.getAttribute('aria-expanded') === 'false' && !game('2').querySelector('.campaigns'), 'poster did not close drops');
    fire();
    check(game('2').querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') === '16', 'wrong next drop progress');
    check(game('2').querySelector('.urgent'), 'collapsed card missing deadline');
    check(game('2').textContent.includes('2 drops') && game('2').textContent.includes('1 tracked drop'), 'listed and tracked counts conflated');
    check(!game('2').querySelector('.campaigns'), 'closed card reopened on refresh');
    const rewards = snapshot.games[1].campaigns[0];
    rewards.drops = Array.from({ length: 6 }, () => ({ name: 'Reward', current: 60, required: 60 }));
    fire();
    const summary = () => game('2').querySelector('.summary').textContent;
    const badge = () => game('2').querySelector('.game-title .pill');
    const checkColor = (label, matches) => {
      for (const theme of ['light', 'dark']) {
        document.querySelector('[data-theme-choice="' + theme + '"]').click();
        const rgb = getComputedStyle(badge()).color.match(/\d+/g).map(Number);
        check(badge().textContent === label && matches(...rgb), 'wrong ' + label + ' color in ' + theme + ' mode');
      }
    };
    snapshot.games[1].dormant = { reason: 'All drops earned', nextCheckAt: now + 300000 };
    fire();
    check(badge().textContent === 'Awaiting claim', 'stale dormant status overrode unconfirmed claims');
    snapshot.games[1].dormant.reason = 'Awaiting claim confirmation';
    fire();
    check(badge().textContent === 'Awaiting claim', 'pending claim labelled as complete or dormant');
    check(summary().includes('6 of 6 tracked drops watched') && summary().includes('Awaiting Twitch confirmation')
      && !game('2').querySelector('[role=progressbar]'), 'finished watch time shown as zero or as a confirmed claim');
    rewards.drops[0].claimed = true;
    rewards.drops[1].current = 25;
    fire();
    check(summary().includes('1 of 6 tracked drops claimed') && summary().includes('4 awaiting confirmation')
      && summary().includes('25/60'), 'finished drops hid remaining watch progress');
    for (const drop of rewards.drops) drop.claimed = true;
    snapshot.games[1].dormant.reason = 'All drops earned';
    fire();
    check(summary().includes('6 of 6 tracked drops claimed') && stat('remaining') === '1', 'confirmed claims missed');
    for (const dormant of [snapshot.games[1].dormant, null]) {
      snapshot.games[1].dormant = dormant;
      fire();
      checkColor('Complete', (r, g, b) => b > g && b > r + 50);
    }
    rewards.drops = campaign.drops;
    const beta = snapshot.games[1];
    beta.campaigns = [];
    beta.listings = [];
    fire();
    check(badge().textContent === 'No campaign listed', 'empty selected game queued');
    beta.listings = [{ ...listing, upcoming: false, drops: [{ id: 'watch', minutes: 60 }] }];
    beta.dormant = { reason: 'Awaiting Twitch inventory', nextCheckAt: now + 60_000 };
    fire();
    check(badge().textContent === 'Awaiting inventory' && game('2').textContent.includes('1 public campaign'),
      'public listing presented as a farming target');
    beta.listings[0].completed = true;
    fire();
    check(badge().textContent === 'Complete' && game('2').textContent.includes('1 completed campaign'),
      'historically completed listing still presented as active');
    beta.listings.push({ ...listing, upcoming: false });
    fire();
    check(badge().textContent === 'Subscription required' && game('2').textContent.includes('1 subscription campaign'),
      'remaining Rust subscription badge presented as watchable');
    beta.campaigns = [rewards];
    beta.listings = [listing];
    beta.dormant = null;
    snapshot.games[1].kickstart = { streamer: 'averse', displayName: 'Averse' };
    fire();
    check(badge().textContent === 'Verify drops' && game('2').querySelector('.kickstart-text').textContent.includes('inventory'),
      'verification prompt does not explain missing Twitch progress');
    snapshot.games[1].kickstart = null;
    fire();
    game('2').querySelector('.name').click();
    check(disclosure('2').getAttribute('aria-expanded') === 'true' && game('2').querySelector('.campaigns'), 'title did not open drops');
    game('2').querySelector('.drop').click();
    check(!game('2').querySelector('.drop'), 'reward click did not close drops');
    game('2').click();
    check(game('2').querySelector('.drop'), 'card background did not open drops');
    snapshot.games.push({ id: '3', name: 'Gamma', campaigns: [], listings: [listing] });
    fire();
    const others = () => document.querySelector('#games [data-key="others"]');
    check(others().textContent.includes('Other games') && game('3') && !disclosure('3'), 'missing catalogue section');
    others().click();
    check(!game('3') && game('2').querySelector('.drop'), 'collapsing catalogue affected selected cards');
    others().click();
    check(game('3') && writes.length === 2, 'browsing cards changed selection');
    const filter = (name) => document.querySelector('[data-filter="' + name + '"]').click();
    filter('Upcoming');
    check(!game('1') && game('2') && game('3'), 'upcoming filter missed a mixed game');
    filter('Active');
    check(game('1') && game('2') && !game('3'), 'upcoming-only listed as active');
    filter('Completed');
    check(!game('1') && !game('2') && !game('3'), 'unclaimed games counted as complete');
    snapshot.games[1].campaigns[0].drops = [{ name: 'Badge', required: 100, current: 100, claimed: true }];
    fire();
    check(game('2') && !game('1') && stat('remaining') === '1', 'live completion or global count incorrect');
    game('2').click();
    check(game('2').querySelector('.summary-progress.done strong')?.textContent === '100%', 'missing complete bar');
    game('2').click();
    filter('All');
    snapshot.games[1].campaigns[0].drops = [...campaign.drops];
    const sources = () => document.querySelector('.sources').textContent;
    const panel = document.getElementById('discovery');
    const status = document.getElementById('catalogStatus');
    check(panel.textContent.includes('DropsAlerts') && sources().includes('Twitch inventory'), 'missing separate sources');
    check(!sources().includes('unavailable'), 'irrelevant refusal shown when catalogue is healthy');
    snapshot.games[0].campaigns[0].id = 'fresh';
    const checkedAt = Date.now();
    Object.assign(snapshot.catalog, {
      active: 3, upcoming: 2, checkedAt, nextCheck: checkedAt + 300000, serverTime: checkedAt,
      checks: [{ at: checkedAt, manual: false, added: 1 }],
      discoveries: [
        { id: 'fresh', at: checkedAt, gameName: 'Alpha', name: '<img src=x>' },
        { id: 'old', at: checkedAt - 26 * 3600000, gameName: 'Beta', name: 'Festival' },
      ],
    });
    snapshot.games[1].campaigns[0].id = 'old';
    fire();
    check(status.textContent === 'Connected' && stat('activeCount') === '3' && stat('upcomingCount') === '2', 'missing discovery totals');
    check(stat('newToday') === '1 new today' && stat('nextCheck') === 'in 05:00', 'wrong discovery times');
    check(game('1').querySelector('.new-campaign') && !game('2').querySelector('.new-campaign'), 'wrong campaign age for NEW');
    const history = document.getElementById('discoveryHistory');
    const toggle = document.getElementById('toggleDiscovery');
    toggle.click();
    fire();
    check(!history.hidden && !history.querySelector('img') && stat('discoveries').includes('<img src=x>'), 'history escaped incorrectly or collapsed');
    check(stat('checks').includes('Auto') && stat('checks').includes('+1 new'), 'missing automatic check');
    const originalFetch = window.fetch;
    let request;
    window.fetch = async (url, opts) => {
      request = [url, opts.method];
      return { ok: true, json: async () => ({ ok: true, added: 0, catalog: { ...snapshot.catalog, manualAt: checkedAt + 30000 } }) };
    };
    const refresh = document.getElementById('refreshCatalog');
    refresh.click();
    check(refresh.disabled, 'can overlap manual checks');
    await tick(0);
    check(refresh.disabled && request.join() === '/api/refreshcatalog,POST' && stat('catalogFeedback').includes('No new campaigns'), 'wrong manual refresh action');
    window.fetch = originalFetch;
    snapshot.catalog.status = 'cached';
    snapshot.catalog.manualAt = checkedAt + 60_000;
    snapshot.catalog.checks.unshift({ at: checkedAt, manual: true, failed: true });
    snapshot.inventoryError = true;
    campaign.drops.push({ id: 'public', name: 'Cat', minutes: 45, publicOnly: true });
    fire();
    check(status.textContent === 'Cached' && sources().includes('last sync'), 'missing cache or inventory warning');
    check(refresh.disabled && stat('checks').includes('Manual') && stat('checks').includes('Failed'), 'missing retry delay or failed check');
    toggle.click();
    const catalog = snapshot.catalog;
    snapshot.catalog = null;
    fire();
    check(panel.hidden && !game('1').querySelector('.new-campaign'), 'disabled discovery still visible');
    snapshot.catalog = catalog;
    check(game('1').textContent.includes('45 min') && game('1').querySelectorAll('.bar').length === 1, 'public reward given progress');
    snapshot.catalog.status = 'unavailable';
    fire();
    check(sources().includes('Twitch campaigns'), 'missing fallback status');
    const pill = (id) => game(id).querySelector('.game-title .pill');
    snapshot.phase = 'watching';
    snapshot.games[1].campaigns[0].id = 'beta';
    snapshot.watching = { campaignIds: ['beta'], gameId: '2', login: 'demo', displayName: 'Demo', gameName: 'Beta', since: now, videoOk: true };
    snapshot.games[0].dormant = { reason: 'No active event', nextCheckAt: now + 60_000 };
    fire();
    const nowCard = document.getElementById('now');
    nowCard.querySelector('.now-head').click();
    check(!nowCard.querySelector('.drop') && game('2').querySelector('.drop'), 'stream shared fold state with game');
    nowCard.click();
    check(nowCard.querySelector('.drop'), 'stream card did not reopen');
    check(pill('2')?.matches('.ok') && pill('2').textContent === 'Farming', 'missing farming pill');
    checkColor('Farming', (r, g, b) => g > r && g > b);
    check(pill('1')?.matches('.warn') && pill('1').textContent === 'Dormant', 'missing dormant pill');
    check(!game('1').textContent.includes('Dormant:'), 'old dormancy line remains');
    const tip = () => document.getElementById(pill('1').getAttribute('aria-describedby'));
    pill('1').querySelector('.dot').click();
    check(tip().textContent.includes('No active event') && tip().textContent.includes('Next check'), 'missing recheck details');
    fire();
    check(document.activeElement === pill('1') && getComputedStyle(tip()).display === 'block', 'live update interrupted status details');
    pill('1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check(getComputedStyle(tip()).display === 'none', 'Escape did not dismiss next check');
    fire();
    check(getComputedStyle(tip()).display === 'none', 'live update reopened dismissed details');
    check(writes.length === 2, 'opening status changed game selection or priority');
    campaign.accountConnected = false;
    campaign.accountLinkURL = 'https://example.com/link';
    snapshot.games[0].dormant.reason = 'Game account not linked';
    snapshot.watching.videoOk = false;
    fire();
    filter('Unlinked');
    check(game('1') && !game('2') && writes.length === 2, 'link filter changed selection');
    filter('All');
    check(pill('1').matches('.bad') && pill('1').textContent === 'Not linked', 'missing account warning');
    check(!game('1').querySelector('.unlinked-note') && game('1').querySelector('a')?.textContent === 'Link account', 'duplicate warning or missing link');
    game('1').querySelector('a').addEventListener('click', (e) => e.preventDefault());
    game('1').querySelector('a').click();
    check(game('1').querySelector('.campaigns') && writes.length === 2, 'link or status click toggled the card');
    check(!pill('2').matches('.ok'), 'stalled game shown as farming');
    snapshot.games[0].dormant = null;
    snapshot.watching = null;
    snapshot.phase = 'searching';
    fire();
    check(pill('2').textContent === 'Queued', 'inactive game still shown as farming');
    snapshot.paused = true;
    fire();
    check(pill('2').textContent === 'Paused', 'paused game still queued');
    snapshot.games[0].name = 'A game with a very long title that wraps on a phone';
    snapshot.games[0].dormant = { reason: 'No active event', nextCheckAt: now + 60_000 };
    fire();
  });
  // Drag across a filtered selection. A live event during the gesture must not remove the grip.
  await page.evaluate(() => {
    window.sample.games[2].priority = 2;
    window.sample.games[2].campaigns = [{ name: 'Final', endAt: new Date(Date.now() + 26 * 3600000).toISOString(),
      drops: [{ name: 'Medal', required: 60, current: 25 }] }];
    window.sample.games[0].listings = window.sample.games[2].listings;
    window.sample.games[1].listings = [];
    window.fireSnapshot();
  });
  const clickFilter = (name) => page.getByRole('button', { name, exact: true }).click();
  await clickFilter('Upcoming');
  if (await page.locator('[data-id="3"] .urgent').count()) throw new Error('Distant campaign marked urgent');
  const moveGrip = async (from, to, cancel = false) => {
    const grip = (id) => page.locator('[data-id="' + id + '"] .grip');
    await grip(from).scrollIntoViewIfNeeded();
    const start = await grip(from).boundingBox();
    const end = await grip(to).boundingBox();
    await page.mouse.move(start.x + 10, start.y + 10);
    await page.mouse.down();
    await page.mouse.move(start.x + 10, start.y + 20);
    await page.evaluate(() => window.fireSnapshot());
    await page.mouse.move(end.x + 10, end.y + 10, { steps: 4 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  await moveGrip('1', '3', true);
  if (await page.evaluate(() => window.gameWrites.length !== 2)) throw new Error('Escape did not cancel drag');
  await moveGrip('1', '3');
  if (await page.evaluate(() => window.gameWrites.at(-1).join() !== '3,2,1')) throw new Error('Drag changed hidden priority');
  await moveGrip('1', '3');
  if (await page.evaluate(() => window.gameWrites.at(-1).join() !== '1,2,3')) throw new Error('Drag upwards failed');
  await clickFilter('All');
  const beta = page.getByRole('button', { name: 'Drops for Beta', exact: true });
  await beta.press('Enter');
  if (await beta.getAttribute('aria-expanded') !== 'false') throw new Error('Keyboard did not close drops');
  await beta.press('Space');
  if (await beta.getAttribute('aria-expanded') !== 'true') throw new Error('Keyboard did not open drops');
  await page.setViewportSize({ width: 360, height: 800 });
  if (await page.locator('header').evaluate((el) => el.scrollWidth > el.clientWidth)) throw new Error('Header overflows on phone');
  await page.getByRole('button', { name: 'Dormant' }).click();
  await page.getByRole('tooltip').waitFor({ state: 'visible', timeout: 2000 });
  for (const element of await page.locator('.game-title .pill, .status-tip:visible').all()) {
    const box = await element.boundingBox();
    if (!box || box.x < 0 || box.x + box.width > 360) throw new Error('Status overflows mobile viewport');
  }
  const phoneCard = page.locator('.game[data-id="2"]');
  await phoneCard.locator(':scope > img').click();
  if (await beta.getAttribute('aria-expanded') !== 'false') throw new Error('Phone poster did not close drops');
  if (await page.locator('.order button:not(.disclosure)').count()) throw new Error('Priority buttons still present');
  const priority = phoneCard.getByRole('slider', { name: 'Priority for Beta' });
  await priority.press('ArrowUp');
  if (await page.evaluate(() => window.gameWrites.at(-1).join() !== '2,1,3')) throw new Error('Keyboard priority move failed');
  if (!await priority.evaluate((el) => document.activeElement === el)) throw new Error('Handle lost focus after moving');
  await page.keyboard.press('ArrowDown');
  if (await page.evaluate(() => window.gameWrites.at(-1).join() !== '1,2,3')) throw new Error('Keyboard priority restore failed');
  if (await beta.getAttribute('aria-expanded') !== 'false') throw new Error('Reordering expanded drops');
  if (await page.locator('#games').evaluate((el) => el.scrollWidth > el.clientWidth)) throw new Error('Games overflow on phone');
  await page.setViewportSize({ width: 1100, height: 1100 });
  await page.evaluate((cdn) => {
    window.sample.games[0].boxArtURL = cdn + '263490_IGDB-40x53.jpg?rev=9';
    window.sample.games[1].boxArtURL = cdn + '515025-{width}x{height}.jpg';
    window.sample.games[2].priority = null;
    window.sample.games[2].boxArtURL = cdn + '1630982727_IGDB-120x160.jpg';
    window.sample.gamesRevision = 10;
    window.fireSnapshot();
  }, cdn);
  const checkPoster = async (id, expected) => {
    const poster = page.locator('[data-id="' + id + '"] > img');
    await poster.scrollIntoViewIfNeeded();
    await page.waitForFunction(([id, url]) => {
      const img = document.querySelector('[data-id="' + id + '"] > img');
      return img?.complete && img.naturalWidth > 0 && img.currentSrc === url;
    }, [id, cdn + expected], { timeout: 3000 });
  };
  await checkPoster('1', '263490_IGDB-240x320.jpg?rev=9');
  await checkPoster('2', '515025-240x320.jpg');
  await checkPoster('3', '1630982727_IGDB-120x160.jpg');
  await page.evaluate((cdn) => {
    window.sample.games[0].boxArtURL = cdn + 'missing-40x53.jpg';
    window.sample.games[2].priority = 2;
    window.fireSnapshot();
  }, cdn);
  await checkPoster('1', 'missing-40x53.jpg');
  await checkPoster('3', '1630982727_IGDB-240x320.jpg');
  await page.evaluate(() => {
    const covers = [...document.querySelectorAll('.game > img, #linking img')];
    window.fireSnapshot();
    if (covers.some(img => !img.isConnected)) throw new Error('Idle update replaced game covers');
    window.sample.games[1].campaigns[0].drops[0].current = 34;
    window.fireSnapshot();
    if (covers.some(img => !img.isConnected || !img.naturalWidth)) throw new Error('Progress update reset loaded covers');
    if (!document.querySelector('.game[data-id="2"]').textContent.includes('34/60')) throw new Error('Live progress stopped');
    window.sample.games[2].boxArtURL = window.sample.games[1].boxArtURL;
    window.fireSnapshot();
    if (!covers[0].isConnected || !covers[1].isConnected) throw new Error('One new poster reset unrelated covers');
  });
  await checkPoster('3', '515025-240x320.jpg');
  console.log('Dashboard checks passed.');
} finally {
  await browser.close();
}
