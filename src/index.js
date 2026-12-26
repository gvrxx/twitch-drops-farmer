import { spawn } from 'node:child_process';
import path from 'node:path';
import { DATA_DIR, VERSION, loadConfig, loadRuntime, saveConfig } from './config.js';
import { Catalog, groupListings, mergeDrops } from './catalog.js';
import { Farmer } from './farmer.js';
import { ActivityLog } from './activity.js';
import { History } from './history.js';
import { startServer } from './server.js';
import { Store } from './store.js';
import { TwitchBrowser } from './twitch.js';
import { createWebhook } from './webhook.js';

// Also written to activity.log, so you can see what happened while you were away or after a restart.
const activity = new ActivityLog(path.join(DATA_DIR, 'activity.log'));
const logLines = activity.recent(200);
let broadcast = () => {};

function log(msg, level = 'info') {
  const line = { t: Date.now(), level, msg };
  logLines.push(line);
  if (logLines.length > 200) logLines.shift();
  activity.append(line);
  console.log(`[${new Date(line.t).toLocaleTimeString()}] ${msg}`);
  broadcast();
}
log(`App started (version ${VERSION}).`);

const warn = msg => log(msg, 'warn');
const config = loadConfig(warn);
const runtime = loadRuntime(config);
let gamesRevision = 0;
const store = new Store();
store.seedGames(config.games);
const history = new History(path.join(DATA_DIR, 'history.json'), warn);

const browser = new TwitchBrowser({
  profileDir: path.join(DATA_DIR, 'browser-profile'),
  headless: runtime.headless,
  channel: runtime.browserChannel,
  // Docker's browser view needs the window on screen.
  minimized: config.minimizeBrowser && !runtime.browserViewPort,
  // Docker: sign in through the browser view in a normal (non-automated) Chrome.
  signInWindow: !!runtime.browserViewPort,
  store,
  log,
});
const loginHint = runtime.browserViewPort
  ? 'Open the browser view (button above) and log in to Twitch in the Chrome window there. Then close that window with the X at its top right, or click Done signing in. Your login is saved for next time.'
  : 'Twitch refuses logins in this automated window. Close it, run the login step (login.command or login.bat), then start the app again.';
const gameName = (id) => store.games.get(id)?.name ?? config.games.find((g) => g.id === id)?.name ?? id;
const webhook = createWebhook({
  url: runtime.discordWebhookUrl,
  notifyClaims: runtime.discordNotifyClaims,
  notifyKickstart: runtime.discordNotifyKickstart,
  log,
});
const catalog = runtime.dropsAlerts ? new Catalog({ file: path.join(DATA_DIR, 'dropsalerts.json'), log }) : null;
const farmer = new Farmer({
  catalog,
  browser,
  store,
  config,
  log,
  loginHint,
  kickstartState: history,
  onChange: () => broadcast(),
  onGameFound: addGameToConfig,
  onKickstartNeeded: (info) => {
    webhook.sendKickstart(info);
  },
  onAutoStarted: (info) => {
    webhook.sendAutoStarted(info);
  },
  onClaim(drop, campaign) {
    const gameId = campaign?.gameId;
    const claim = { gameId, game: gameName(gameId), campaign: campaign?.name, drop: drop.benefit ?? drop.name, image: drop.image };
    history.addClaim(claim);
    log(`Claimed ${claim.drop} (${claim.game}).`, 'success');
    webhook.sendClaim(claim);
  },
  onWatch: (gameId, minutes) => history.addWatch(gameId, gameName(gameId), minutes),
});
store.onChange = () => broadcast();

let hadCatalog = false;
async function refreshCatalog(manual) {
  const pending = catalog.refresh({ manual });
  broadcast();
  const added = await pending;
  const entries = catalog.listings();
  const changedRequirements = store.setListings(entries);
  const available = entries.length > 0;
  const changedSource = hadCatalog !== available;
  hadCatalog = available;
  const selected = added.filter((c) => config.games.some((g) => g.id === c.gameId));
  if (selected.length) {
    for (const c of selected) log(`New DropsAlerts listing for ${c.gameName}: ${c.name}.`);
    if (runtime.discordNotifyCampaigns) void webhook.sendCampaigns(selected);
  }
  const waiting = ['idle', 'dormant', 'blocked'].includes(farmer.phase);
  if ((waiting && (selected.length || changedSource)) || config.games.some(g => changedRequirements.has(g.id))) {
    farmer.wake({ refresh: true });
  }
  broadcast();
  if (manual) return { added: added.length, catalog: catalog.snapshot() };
}

// Saved with the game so games without an event keep their picture after a restart.
function boxArt(url) {
  return typeof url === 'string' && url.startsWith('https://static-cdn.jtvnw.net/') ? url : undefined;
}

function addGameToConfig(game) {
  if (config.games.some((g) => g.id === game.id)) return log(`${game.name} is already selected.`);
  const games = [...config.games, game];
  saveConfig({ ...config, games });
  config.games = games;
  gamesRevision++;
  store.seedGames([game]);
  log(`Added ${game.name}.`);
}

function snapshot() {
  const now = Date.now();
  const selected = new Map(config.games.map((g, i) => [g.id, i]));
  const entries = (catalog?.listings(now) ?? []).map(c => store.listingForAccount(c));
  const byId = new Map(entries.map((c) => [c.id, c]));
  const listings = groupListings(entries, store, now);
  const gameIds = new Set([...selected.keys(), ...listings.keys()]);
  for (const c of store.campaigns.values()) if (c.gameId && store.isActive(c, now)) gameIds.add(c.gameId);

  const games = [...gameIds].map((id) => {
    const publicCampaigns = listings.get(id) ?? [];
    const farmable = new Set(store.farmableCampaigns(id, now).map((c) => c.id));
    const game = store.games.get(id) ?? config.games.find((g) => g.id === id) ?? { id };
    const campaigns = [...store.campaigns.values()]
      .filter((c) => c.gameId === id && store.isActive(c, now))
      .sort((a, b) => Date.parse(a.endAt ?? 0) - Date.parse(b.endAt ?? 0))
      .map((c) => {
        const match = byId.get(c.id);
        const listing = match?.gameId === id ? match : null;
        const inventory = store.campaignDrops(c).map((d) => ({
          id: d.id, name: d.benefit ?? d.name, image: d.image,
          current: d.current ?? 0, required: d.required, subs: d.subs, claimed: d.claimed,
        }));
        const drops = mergeDrops(listing, inventory);
        return {
          id: c.id, name: c.name, endAt: c.endAt,
          farmable: farmable.has(c.id),
          accountConnected: c.accountConnected,
          accountLinkURL: c.accountLinkURL,
          allowedChannels: c.allow?.enabled ? c.allow.channels.length : 0,
          restricted: c.allow == null && listing?.restricted,
          detailsLoaded: drops.length > 0,
          drops,
        };
      });
    const saved = config.games.find((g) => g.id === id);
    return {
      id,
      name: game.name ?? publicCampaigns[0]?.gameName ?? id,
      boxArtURL: game.boxArtURL ?? saved?.boxArtURL ?? publicCampaigns[0]?.boxArtURL,
      // Only selected games need reward artwork and requirements on every event.
      listings: publicCampaigns.map(({ id: campaignId, name, start, end, restricted, drops }) => ({
        id: campaignId, name, start, end, restricted, upcoming: start > now,
        completed: drops.length > 0 && drops.every(d => d.claimed),
        drops: selected.has(id) ? drops : undefined,
      })),
      priority: selected.get(id) ?? null,
      dormant: farmer.dormant.get(id) ?? null,
      kickstart: farmer.kickstarts.get(id) ?? null,
      campaigns,
    };
  });
  games.sort((a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9) || a.name.localeCompare(b.name));

  const w = farmer.watching;
  return {
    phase: farmer.phase,
    message: farmer.message,
    paused: farmer.paused,
    user: store.user,
    watching: w && {
      login: w.login,
      displayName: w.displayName,
      gameId: w.gameId,
      gameName: gameName(w.gameId),
      campaignIds: w.campaignIds,
      since: w.since,
      videoOk: w.videoOk ?? true,
      pageHidden: w.pageHidden,
    },
    campaignsRefused: farmer.campaignsRefused,
    gamesRevision,
    inventoryError: farmer.inventoryError,
    catalog: catalog?.snapshot(),
    probing: farmer.probing && {
      gameId: farmer.probing.gameId,
      gameName: gameName(farmer.probing.gameId),
      login: farmer.probing.login,
      displayName: farmer.probing.displayName,
      startedAt: farmer.probing.startedAt,
    },
    webhookConfigured: webhook.configured,
    lastCampaignRefresh: farmer.lastCampaignRefresh,
    lastInventoryRefresh: farmer.lastInventoryRefresh,
    autoClaim: config.autoClaim,
    farmOrder: config.farmOrder,
    version: VERSION,
    history: history.snapshot(),
    browserViewPort: runtime.browserViewPort,
    signingIn: browser.signingIn,
    games,
    log: logLines.slice(-80),
  };
}

const actions = {
  games(body) {
    if (!Array.isArray(body.games)) throw new Error('games must be a list');
    const games = body.games
      .filter((g) => g && typeof g.id === 'string')
      .map((g) => ({ id: g.id, name: String(g.name ?? store.games.get(g.id)?.name ?? g.id), boxArtURL: boxArt(g.boxArtURL) }));
    saveConfig({ ...config, games });
    config.games = games;
    gamesRevision++;
    store.seedGames(games);
    log(config.games.length ? `Farming order: ${config.games.map((g) => g.name).join(' → ')}` : 'No games selected.');
    farmer.wake({ refresh: true });
    return { gamesRevision };
  },
  async searchgames(body) {
    const term = String(body.term ?? '').trim().slice(0, 80);
    if (term.length < 2) return { games: [] };
    const games = await browser.searchGames(term);
    const words = term.split(/\s+/);
    if (games.length || words.length < 2) return { games };
    // Twitch finds nothing while the last word is half-typed ("hollow kn"),
    // so search without it and keep the names that match what was typed.
    const looser = await browser.searchGames(words.slice(0, -1).join(' '));
    return { games: looser.filter((g) => g.name.toLowerCase().includes(term.toLowerCase())) };
  },
  addgame(body) {
    const name = String(body.name ?? '').trim();
    if (!name) throw new Error('Enter a game name');
    farmer.addGame(name);
  },
  autoclaim(body) {
    saveConfig({ ...config, autoClaim: !!body.enabled });
    config.autoClaim = !!body.enabled;
    log(`Auto-claim ${config.autoClaim ? 'on' : 'off'}.`);
  },
  order(body) {
    if (!['ending', 'priority'].includes(body.order)) throw new Error('order must be "ending" or "priority"');
    saveConfig({ ...config, farmOrder: body.order });
    config.farmOrder = body.order;
    log(config.farmOrder === 'ending' ? 'Farming order: campaigns ending soonest first.' : 'Farming order: your game order.');
    farmer.wake();
  },
  signindone() {
    if (!browser.finishSignIn()) throw new Error('No sign-in window is open');
  },
  snoozegame(body) {
    const gameId = String(body.gameId ?? '').trim();
    if (!gameId) throw new Error('Missing gameId');
    farmer.snoozeGame(gameId, 7);
  },
  async testwebhook() {
    await webhook.sendTest();
    log('Sent test notification to Discord.', 'success');
  },
  refresh() {
    farmer.wake({ refresh: true });
  },
  refreshcatalog() {
    if (!catalog) throw new Error('DropsAlerts discovery is disabled.');
    return pollCatalog(true);
  },
  pause() {
    farmer.setPaused(true);
  },
  resume() {
    farmer.setPaused(false);
  },
};

const dashboardUrl = `http://127.0.0.1:${runtime.port}`;
const server = startServer({ port: runtime.port, bindHost: runtime.bindHost, allowedHosts: runtime.allowedHosts, snapshot, actions });
broadcast = server.broadcast;
try {
  await server.listening;
} catch (err) {
  if (err.code !== 'EADDRINUSE') throw err;
  // Most likely the app is already running, so point at it instead of starting a second browser.
  console.log(`Drops Farmer is already running (port ${runtime.port} is in use). Its dashboard: ${dashboardUrl}`);
  console.log('To restart it, stop the running copy first with Ctrl+C in its window.');
  if (process.argv.includes('--open')) openInDefaultBrowser(dashboardUrl);
  process.exit(1);
}
console.log(`Dashboard: http://${runtime.bindHost === '0.0.0.0' ? '<this machine>' : runtime.bindHost}:${runtime.port}`);
if (process.argv.includes('--open')) openInDefaultBrowser(dashboardUrl);

function openInDefaultBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

browser.on('closed', () => {
  history.save();
  console.log('Browser window closed. Stopping.');
  process.exit(0);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    history.save();
    await browser.close();
    process.exit(0);
  });
}

// Resolve the first discovery source before the farmer decides whether a
// Twitch fallback is needed. Browser startup runs concurrently with the request.
let catalogTimer;
async function pollCatalog(manual = false) {
  const result = await refreshCatalog(manual);
  // Both entry points share one timer, including when a manual check resets the interval.
  clearTimeout(catalogTimer);
  const wait = Math.max(1000, Math.min(2_147_483_647, catalog.nextCheck - Date.now()));
  catalogTimer = setTimeout(pollCatalog, wait).unref();
  return result;
}
if (catalog) setInterval(broadcast, 60_000).unref();
await Promise.all([browser.start(), catalog && pollCatalog()]);
farmer.run();
