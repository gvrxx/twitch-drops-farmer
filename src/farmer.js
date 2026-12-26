import { publicWatchFrom } from './catalog.js';

const MIN = 60_000;
const HEALTH_CHECK_MS = 30_000;
const STALL_MS = 25 * MIN; // no progress for this long on a channel -> try another
const MAX_ALLOWLIST_PROBES = 8;
const DORMANT_RECHECK_MS = 3 * 24 * 60 * MIN;
const DORMANT_POLL_MS = 60 * MIN; // wakes hourly so a sleeping computer can't stretch the wait
const CAMPAIGN_START_GRACE_MS = 5 * MIN; // lets Twitch mark a new campaign active
const PROBE_MAX_MS = 10 * MIN; // try watching a live drops stream this long before asking for manual kickstart
const PROBE_COOLDOWN_MS = 24 * 60 * MIN;
const ALERT_COOLDOWN_MS = 72 * 60 * MIN;

export class Farmer {
  paused = false;
  phase = 'starting'; // starting | login | refreshing | searching | watching | idle | dormant | blocked | paused
  message = '';
  watching = null; // { login, displayName, gameId, campaignIds, since, stallSince, progressAtStart, lastVideoTime, badChecks, reloaded }
  lastCampaignRefresh = 0;
  lastInventoryRefresh = 0;
  inventoryError = false;
  #inventoryAttempt = 0;
  #usingCatalog = false;
  dormant = new Map(); // gameId -> { reason, nextCheckAt } for selected games with nothing to farm
  kickstarts = new Map(); // gameId -> { streamer, displayName, viewers, detectedAt }
  probing = null; // { gameId, login, displayName, viewers, startedAt }
  campaignsRefused = false; // Twitch refused the campaigns list at the last load (failed integrity check)
  #bad = new Map(); // login -> time until which we avoid it
  #wakeFn = null;
  #woken = false;
  #forceRefresh = true;
  #claimPending = false;
  #gameLookups = []; // names waiting to be resolved in the helper tab
  #unclaimed = null; // ids of drops known to be unclaimed at the last inventory check

  constructor({ browser, store, catalog = null, config, log, loginHint, onChange, onGameFound, onClaim = () => {}, onWatch = () => {}, kickstartState = null, onKickstartNeeded = () => {}, onAutoStarted = () => {} }) {
    this.catalog = catalog;
    this.loginHint = loginHint;
    this.onGameFound = onGameFound;
    this.onClaim = onClaim; // (drop, campaign) for each newly claimed drop
    this.onWatch = onWatch; // (gameId, minutes) of video that actually played
    this.kickstartState = kickstartState;
    this.onKickstartNeeded = onKickstartNeeded;
    this.onAutoStarted = onAutoStarted;
    this.browser = browser;
    this.store = store;
    this.config = config;
    this.log = log;
    this.onChange = onChange;
    store.onAccountChange = () => {
      this.#unclaimed = null;
      this.dormant.clear();
      this.kickstarts.clear();
      this.probing = null;
      this.lastInventoryRefresh = 0;
      this.wake({ refresh: true });
    };
    browser.on('claimable', () => {
      this.#claimPending = true;
      this.wake();
    });
  }

  snoozeGame(gameId, days = 3) {
    this.kickstartState?.snoozeGame(gameId, days);
    this.kickstarts.delete(gameId);
    if (this.probing?.gameId === gameId) {
      this.probing = null;
      this.wake();
    }
    this.log(`Snoozed kickstart alerts for ${this.#gameName(gameId)} for ${days} days.`);
    this.onChange();
  }

  // Interrupts the current wait so the loop re-plans right away.
  wake({ refresh = false } = {}) {
    if (refresh) this.#forceRefresh = true;
    this.#woken = true;
    this.#wakeFn?.();
  }

  // Queued because the helper tab can only do one thing at a time.
  addGame(name) {
    this.#gameLookups.push(name);
    this.wake();
  }

  setPaused(paused) {
    this.paused = paused;
    if (paused) this.probing = null;
    this.log(paused ? 'Paused.' : 'Resumed.');
    this.wake();
  }

  async run() {
    for (;;) {
      try {
        await this.#tick();
      } catch (err) {
        if (this.browser.closed) return;
        // Usually the computer sleeping or the connection dropping; it recovers on its own.
        const offline = /ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_|Timeout \d+ms exceeded/.test(err.message);
        if (offline) this.log("Couldn't reach Twitch (computer asleep or connection down). Retrying in 30 seconds.", 'warn');
        else this.log(`Error: ${err.message}`, 'error');
        if (this.watching || this.probing) await this.#stopWatching().catch(() => {});
        this.probing = null;
        await this.#sleep(30_000);
      }
    }
  }

  #setPhase(phase, message = '') {
    this.phase = phase;
    this.message = message;
    this.onChange();
  }

  // Resolves after ms, or right away once wake() has been called this tick.
  #sleep(ms) {
    if (this.#woken) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.#wakeFn = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.#wakeFn = done;
    });
  }

  async #tick() {
    this.#woken = false;
    if (!(await this.browser.isLoggedIn())) await this.#waitForLogin();
    await this.#resolveGameLookups();

    if (this.paused) {
      await this.#stopWatching();
      this.#setPhase('paused', 'Paused from the dashboard.');
      await this.#sleep(10 * MIN);
      return;
    }

    const { forced, campaignsChecked } = await this.#refreshIfDue();
    await this.#reconcileKickstarts(campaignsChecked);

    if (this.probing) {
      await this.#runProbe();
      return;
    }

    // Nothing to plan with. Most likely Twitch refused the list; otherwise the page came back empty.
    if (this.store.campaigns.size === 0 && this.config.games.length) {
      await this.#stopWatching();
      // No personal campaign yet. A reward can open before the next inventory poll.
      const now = Date.now();
      let wait = 5 * MIN;
      if (this.#usingCatalog) {
        const selected = new Set(this.config.games.map(g => g.id));
        for (const c of this.catalog.listings(now)) {
          if (!selected.has(c.gameId)) continue;
          const from = this.#trialStart(c, now);
          if (from > now) wait = Math.min(wait, from - now);
        }
      }
      if (this.kickstarts.size > 0) {
        this.#setPhase('idle', `Drops streams are live for ${this.kickstarts.size} selected game${this.kickstarts.size === 1 ? '' : 's'} — kickstart in your normal browser, then click Refresh now.`);
        await this.#sleep(this.#usingCatalog ? wait : this.config.campaignRefreshMinutes * MIN);
      } else if (this.#usingCatalog) {
        this.#setPhase('idle', 'No active campaigns confirmed in Twitch inventory. Checking again within 5 minutes.');
        await this.#sleep(wait);
      } else if (this.campaignsRefused) {
        this.#setPhase('blocked', `Twitch is refusing to send your drop campaigns to this browser (failed integrity check), so nothing can be farmed. Trying again in ${this.config.campaignRefreshMinutes} minutes.`);
        await this.#sleep(this.config.campaignRefreshMinutes * MIN);
      } else {
        this.#setPhase('idle', "Twitch's campaigns page came back empty. Trying again in 5 minutes.");
        await this.#sleep(5 * MIN);
      }
      this.#forceRefresh = true;
      return;
    }

    if (this.config.games.length === 0) {
      await this.#stopWatching();
      this.#setPhase('idle', 'Pick at least one game in the dashboard.');
      await this.#sleep(30 * MIN);
      return;
    }

    this.#updateDormant(forced);
    const target = await this.#pickTarget();
    if (!target) {
      await this.#stopWatching();
      if (this.#allDormant()) {
        await this.browser.clearHelper();
        const next = this.#nextDormantCheck();
        this.#setPhase('dormant', `Your selected games have no drops to earn right now. Next check: ${formatTime(next)}.`);
        await this.#sleep(Math.min(DORMANT_POLL_MS, next - Date.now()));
        return;
      }
      this.#setPhase('idle', 'No live drops-enabled streams for your selected games right now. Checking again in 5 minutes.');
      await this.#sleep(5 * MIN);
      return;
    }

    if (this.watching?.login !== target.login) {
      this.log(`Watching ${target.displayName} for ${this.#gameName(target.gameId)}.`);
      await this.browser.watch(target.login);
      this.watching = {
        ...target,
        since: Date.now(),
        stallSince: Date.now(),
        loadedAt: Date.now(),
        lastCheck: Date.now(),
        progressAtStart: this.store.progressSum(target.gameId),
        lastVideoTime: null,
        badChecks: 0,
        reloaded: false,
      };
    } else {
      this.watching.campaignIds = target.campaignIds;
    }
    this.#setPhase('watching');
    await this.#watchUntilNextRefresh();
  }

  async #resolveGameLookups() {
    while (this.#gameLookups.length) {
      const name = this.#gameLookups.shift();
      this.#setPhase('searching', `Looking up ${name}…`);
      const game = await this.browser.lookupGame(name);
      if (game) {
        this.onGameFound(game);
        this.#forceRefresh = true;
      } else {
        this.log(`Couldn't find "${name}" on Twitch. Use the game's exact name from its Twitch category page.`, 'warn');
      }
    }
  }

  async #waitForLogin() {
    this.watching = null;
    this.probing = null;
    this.#setPhase('login', this.loginHint);
    if (this.browser.signsInItself) {
      this.log('Not logged in. Opening a sign-in window in the browser view.');
      for (;;) {
        const { failed, errors } = await this.browser.signIn();
        if (await this.browser.isLoggedIn()) break;
        if (failed) {
          this.log(`The sign-in window closed straight away${errors ? ` (${errors})` : ''}. Trying again in 30 seconds.`, 'warn');
          await new Promise((r) => setTimeout(r, 30_000));
        } else {
          this.log('Still not logged in. Opening the sign-in window again.', 'warn');
        }
      }
    } else {
      this.log('Not logged in. Waiting for you to log in to Twitch.');
      await this.browser.openLogin();
      while (!(await this.browser.isLoggedIn())) await new Promise((r) => setTimeout(r, 3000));
    }
    this.log('Logged in.');
    this.#forceRefresh = true;
    await this.browser.stopWatching();
  }

  // Returns { forced, campaignsChecked }.
  async #refreshIfDue() {
    const now = Date.now();
    const usingCatalog = !!this.catalog?.listings(now).length;
    const sourceChanged = usingCatalog !== this.#usingCatalog;
    this.#usingCatalog = usingCatalog;
    const dormantUntil = !this.probing && this.#allDormant() ? this.#nextDormantCheck() : null;
    if (dormantUntil && now < dormantUntil && !sourceChanged && !this.#forceRefresh && !this.#claimPending) {
      return { forced: false, campaignsChecked: false };
    }
    const force = this.#forceRefresh || dormantUntil != null || sourceChanged;
    this.#forceRefresh = false;
    let campaignsChecked = false;

    if (usingCatalog) {
      // The independent catalogue poll supplies discovery. Never request Twitch's
      // full list here, including on manual refresh or while using the cache.
      this.campaignsRefused = false;
      campaignsChecked = force || this.catalog.checkedAt !== this.lastCampaignRefresh;
      this.lastCampaignRefresh = this.catalog.checkedAt;
    } else if (force || now - this.lastCampaignRefresh >= this.config.campaignRefreshMinutes * MIN) {
      this.#setPhase('refreshing', 'Checking the Twitch campaign list…');
      const since = Date.now();
      try {
        await this.browser.loadCampaigns(this.config.games.map((g) => g.name));
        this.#noteRefusal(this.store.campaignsRefusedSince(since));
        this.log(`Loaded ${this.store.campaigns.size} campaigns.`, this.store.campaigns.size ? 'info' : 'warn');
      } catch (err) {
        if (this.browser.closed) throw err;
        this.log('Twitch campaign list unavailable. Continuing with inventory.', 'warn');
      }
      this.lastCampaignRefresh = Date.now();
      campaignsChecked = true;
    }
    if (force || this.#claimPending || now - this.#inventoryAttempt >= this.config.inventoryRefreshMinutes * MIN) {
      this.#claimPending = false;
      this.#setPhase('refreshing', 'Checking your drops inventory…');
      let clicked = 0;
      try {
        await this.browser.loadInventory();
        if (this.browser.inventoryConfirmed !== false) {
          // Capture unclaimed drops before the first click, including on startup.
          this.#recordClaims();
          if (this.config.autoClaim) clicked = await this.browser.claimAll();
        }
      } catch (err) {
        this.inventoryError = true;
        this.#claimPending = true;
        throw err;
      }
      this.#inventoryAttempt = Date.now();
      if (this.browser.inventoryConfirmed === false) {
        if (!this.inventoryError) this.log('Twitch inventory did not load. Keeping the last confirmed progress.', 'warn');
        this.inventoryError = true;
      } else {
        this.inventoryError = false;
        this.lastInventoryRefresh = this.#inventoryAttempt;
        if (clicked) {
          const confirmed = this.#recordClaims();
          if (clicked > confirmed) this.log('Claim requested. Waiting for Twitch inventory confirmation.');
        }
      }
    }
    if (this.phase === 'refreshing') this.#setPhase(this.watching ? 'watching' : 'searching');
    return { forced: force, campaignsChecked };
  }

  // Use the same availability rule for public trials and dormant wakeups.
  #trialStart(c, now) {
    const known = this.store.campaigns.get(c.id);
    if (known && (this.store.isActive(known, now) || ['EXPIRED', 'DISABLED'].includes(known.status))) return Infinity;
    return publicWatchFrom(this.store.listingForAccount(c), now);
  }

  #candidates(gameId, now) {
    if (!this.#usingCatalog) return null;
    return this.catalog.listings(now).filter(c => c.gameId === gameId && this.#trialStart(c, now) === now);
  }

  #allowed(candidates, login) {
    return !candidates || candidates.some((c) => !c.restricted || c.channels.includes(login.toLowerCase()));
  }

  async #trialStreams(gameId) {
    const candidates = this.#candidates(gameId, Date.now());
    if (candidates?.length === 0) return [];
    return (await this.browser.findStreams(gameId)).filter((s) => !this.#isBad(s.login) && this.#allowed(candidates, s.login));
  }

  // Manages 10-minute auto-start probes and kickstart alerts for unconfirmed games.
  async #reconcileKickstarts(campaignsChecked) {
    const now = Date.now();
    // A failed inventory read tells us nothing about eligibility. Retry without a cooldown.
    if (this.inventoryError) {
      this.kickstarts.clear();
      if (this.probing) {
        this.probing = null;
        await this.#stopWatching();
      }
      return;
    }
    const selected = new Set(this.config.games.map((g) => g.id));
    for (const id of this.kickstarts.keys()) if (!selected.has(id)) this.kickstarts.delete(id);

    // Check active 10-minute probe result first.
    if (this.probing) {
      const p = this.probing;
      if (!selected.has(p.gameId)) {
        this.probing = null;
        await this.#stopWatching();
      } else if (this.store.farmableCampaigns(p.gameId, now).length > 0) {
        this.probing = null;
        this.kickstarts.delete(p.gameId);
        this.kickstartState?.clearKickstartState(p.gameId);
        const camp = this.store.farmableCampaigns(p.gameId, now)[0];
        this.log(`Auto-started farming ${this.#gameName(p.gameId)}!`, 'success');
        this.onAutoStarted({
          gameId: p.gameId,
          gameName: this.#gameName(p.gameId),
          boxArtURL: this.#gameBoxArt(p.gameId),
          campaignName: camp?.name,
          streamer: p.login,
        });
      } else if (!this.#allowed(this.#candidates(p.gameId, now), p.login)) {
        this.probing = null;
        await this.#stopWatching();
      } else if (now - p.startedAt >= PROBE_MAX_MS) {
        this.probing = null;
        await this.#stopWatching();
        this.kickstartState?.markProbed(p.gameId, now);
        this.#flagKickstart(p.gameId, { login: p.login, displayName: p.displayName, viewers: p.viewers }, now);
      }
    }

    // A successful full Twitch list makes unconfirmed-game hints unnecessary.
    if (!this.#usingCatalog && !this.campaignsRefused) {
      this.kickstarts.clear();
      this.probing = null;
      return;
    }

    const knownGames = new Set([...this.store.campaigns.values()]
      .filter((c) => this.store.isActive(c, now)).map((c) => c.gameId));
    const farmableGames = new Set(this.config.games
      .filter((g) => this.store.farmableCampaigns(g.id, now).length).map((g) => g.id));
    for (const g of this.config.games) {
      if (!farmableGames.has(g.id) && (this.#usingCatalog
        ? this.#candidates(g.id, now).length > 0 : !knownGames.has(g.id))) continue;
      this.kickstarts.delete(g.id);
      if (farmableGames.has(g.id)) {
        const ks = this.kickstartState?.getKickstartState(g.id);
        if (ks && (ks.alertedAt || ks.probedAt || ks.snoozedUntil)) this.kickstartState.clearKickstartState(g.id);
      }
    }

    if (!campaignsChecked || this.config.games.length === 0) return;

    const hasFarmable = farmableGames.size > 0;
    for (const g of this.config.games) {
      if (this.probing?.gameId === g.id || farmableGames.has(g.id)) continue;
      // A completed campaign for this game doesn't rule out a different public event.
      if (!this.#usingCatalog && knownGames.has(g.id)) continue;
      const ks = this.kickstartState?.getKickstartState(g.id) ?? {};
      if ((ks.snoozedUntil && ks.snoozedUntil > now) || (!this.#usingCatalog && ks.completedUntil > now)) {
        this.kickstarts.delete(g.id);
        continue;
      }
      const recentlyProbed = ks.probedAt && now - ks.probedAt < PROBE_COOLDOWN_MS;
      // Listed games can wait for an automatic trial while another game is farming.
      if (this.#usingCatalog && hasFarmable && !recentlyProbed) {
        this.kickstarts.delete(g.id);
        continue;
      }
      const streams = await this.#trialStreams(g.id);
      if (streams.length === 0) {
        this.kickstarts.delete(g.id);
        continue;
      }
      const top = streams[0];
      if (!hasFarmable && !recentlyProbed) {
        // Probe one unstarted game at a time; defer others until this probe finishes.
        if (!this.probing) {
          this.probing = { gameId: g.id, login: top.login, displayName: top.displayName ?? top.login, viewers: top.viewers ?? 0, startedAt: now };
          this.kickstarts.delete(g.id);
          this.log(`Drops streams are live for ${this.#gameName(g.id)}; watching ${this.probing.displayName} for 10 min to see if drops start automatically.`);
        }
      } else {
        this.#flagKickstart(g.id, top, now);
      }
    }
    this.onChange();
  }

  #flagKickstart(gameId, stream, now = Date.now()) {
    const info = {
      streamer: stream.login,
      displayName: stream.displayName ?? stream.login,
      viewers: stream.viewers ?? 0,
      detectedAt: now,
    };
    this.kickstarts.set(gameId, info);
    const ks = this.kickstartState?.getKickstartState(gameId) ?? {};
    const recentlyAlerted = ks.alertedAt && now - ks.alertedAt < ALERT_COOLDOWN_MS;
    if (!recentlyAlerted) {
      this.kickstartState?.markAlerted(gameId, now);
      this.log(`Drops live for ${this.#gameName(gameId)} (${info.displayName}) — manual kickstart needed.`, 'warn');
      this.onKickstartNeeded({
        gameId,
        gameName: this.#gameName(gameId),
        boxArtURL: this.#gameBoxArt(gameId),
        ...info,
      });
    }
    this.onChange();
  }

  async #runProbe() {
    const p = this.probing;
    if (this.watching?.login !== p.login || this.watching?.gameId !== p.gameId) {
      await this.browser.watch(p.login);
      this.watching = {
        login: p.login,
        displayName: p.displayName,
        gameId: p.gameId,
        campaignIds: [],
        since: Date.now(),
        stallSince: Date.now(),
        loadedAt: Date.now(),
        lastCheck: Date.now(),
        progressAtStart: 0,
        lastVideoTime: null,
        badChecks: 0,
        reloaded: false,
      };
    }
    this.#setPhase('watching', `Testing ${p.displayName} for 10 min to see if ${this.#gameName(p.gameId)} drops start…`);
    await this.#watchUntilNextRefresh();
    // If the probed stream raided, switched games, or went offline, fail over instead of re-watching it.
    if (this.probing && (!this.watching || this.#isBad(p.login))) {
      if (!this.#isBad(p.login)) this.#markBad(p.login, 15, `${p.displayName} stopped streaming ${this.#gameName(p.gameId)}`);
      const [next] = await this.#trialStreams(p.gameId);
      if (next) {
        this.probing = { ...p, login: next.login, displayName: next.displayName ?? next.login, viewers: next.viewers ?? 0 };
        this.log(`Switching probe for ${this.#gameName(p.gameId)} to ${this.probing.displayName}.`);
      } else {
        this.probing = null;
      }
    }
  }

  // Logs only when the refusal starts or stops, not on every retry.
  #noteRefusal(refused) {
    if (refused && !this.campaignsRefused) {
      this.log("Twitch refused the full drop campaigns list (failed integrity check). Checking your inventory for confirmed progress.", 'warn');
    } else if (!refused && this.campaignsRefused) {
      this.log('Twitch is sending drop campaigns again.', 'success');
    }
    this.campaignsRefused = refused;
  }

  // Marks selected games with nothing to farm as dormant, and wakes any that
  // have drops again. A forced refresh counts as a recheck of dormant games.
  #updateDormant(forced) {
    const now = Date.now();
    const selected = new Set(this.config.games.map((g) => g.id));
    for (const id of this.dormant.keys()) if (!selected.has(id)) this.dormant.delete(id);
    // No campaigns at all means the page didn't load properly, not that there are no events.
    if (this.store.campaigns.size === 0) return;

    for (const id of selected) {
      const entry = this.dormant.get(id);
      if (this.store.farmableCampaigns(id, now).length) {
        if (entry) this.log(`${this.#gameName(id)} has drops available again.`, 'success');
        this.dormant.delete(id);
        continue;
      }
      if (entry && !forced && now < entry.nextCheckAt && entry.reason !== 'Awaiting claim confirmation') continue;
      let nextDrop = this.store.nextDropStart(id, now);
      let start = this.store.nextCampaignStart(id, now) ?? Infinity;
      for (const c of this.catalog?.listings(now) ?? []) {
        if (c.gameId !== id) continue;
        if (c.start > now) start = Math.min(start, c.start);
        else {
          const from = this.#trialStart(c, now);
          if (from > now) nextDrop = Math.min(nextDrop, from);
        }
      }
      let reason = this.store.dormantReason(id, now);
      const awaitingClaim = reason === 'Awaiting claim confirmation';
      if (!awaitingClaim && nextDrop < Infinity) reason = 'Waiting for next drop to start';
      // With the list refused, "no event" only means none is visible to us. Check
      // again at each campaign reload, so a lifted block is noticed quickly.
      const blind = this.campaignsRefused && reason === 'No active event';
      if (blind) reason = "Can't see its campaigns (Twitch is blocking the list)";
      const unconfirmed = this.#candidates(id, now)?.length > 0;
      if (unconfirmed && !awaitingClaim) reason = 'Awaiting Twitch inventory';
      const recheck = awaitingClaim ? this.config.inventoryRefreshMinutes * MIN
        : unconfirmed ? 5 * MIN : blind ? this.config.campaignRefreshMinutes * MIN : DORMANT_RECHECK_MS;
      const nextCheckAt = Math.min(now + recheck, nextDrop, start + CAMPAIGN_START_GRACE_MS);
      this.dormant.set(id, { reason, nextCheckAt });
      // Rechecks that change nothing stay quiet; the dashboard shows the next check time.
      if (entry?.reason !== reason) this.log(`${this.#gameName(id)} is dormant (${reason}). Next check: ${formatTime(nextCheckAt)}.`);
    }
    this.onChange();
  }

  // Reports drops that were unclaimed at the previous inventory check and are
  // claimed now, whether the app or you claimed them. The first check only
  // takes stock, so drops claimed before the app started aren't reported.
  // Returns how many it reported.
  #recordClaims() {
    const drops = [...this.store.drops.values()];
    let reported = 0;
    if (this.#unclaimed) {
      for (const d of drops) {
        if (!d.claimed || !this.#unclaimed.has(d.id)) continue;
        const camp = this.store.campaigns.get(d.campaignId);
        this.onClaim(d, camp);
        const rewards = camp?.gameId ? this.store.campaignDrops(camp) : [];
        if (rewards.length && rewards.every((drop) => drop.claimed)) {
          this.kickstartState?.markCompleted(camp.gameId, Date.parse(camp.endAt));
        }
        reported++;
      }
    }
    // Twitch can report progress before it supplies a watch requirement.
    this.#unclaimed = new Set(drops
      .filter(d => !d.claimed && (d.required != null || d.current > 0 || d.instanceId))
      .map(d => d.id));
    return reported;
  }

  // Selected games in the order to try them. With farmOrder 'ending', the game
  // whose next campaign ends soonest comes first; the dashboard order breaks ties.
  #gameOrder() {
    const games = this.config.games.map((g) => g.id);
    if (this.config.farmOrder === 'priority') return games;
    const soonest = (id) => Math.min(...this.store.farmableCampaigns(id).map((c) => Date.parse(c.endAt ?? '') || Infinity), Infinity);
    const ends = new Map(games.map((id) => [id, soonest(id)]));
    return games.sort((a, b) => ends.get(a) - ends.get(b) || 0); // Infinity - Infinity is NaN
  }

  #allDormant() {
    return this.config.games.length > 0 && this.config.games.every((g) => this.dormant.has(g.id));
  }

  #nextDormantCheck() {
    return Math.min(...[...this.dormant.values()].map((d) => d.nextCheckAt));
  }

  // First game (see #gameOrder) with something to earn and a live eligible
  // channel. Keeps the current channel when it's still a valid choice for that game.
  async #pickTarget() {
    for (const gameId of this.#gameOrder()) {
      const campaigns = this.store.farmableCampaigns(gameId);
      if (campaigns.length === 0) continue;
      const eligibleFor = (login) => campaigns.filter((c) => this.store.channelAllowed(c, login)).map((c) => c.id);

      const current = this.watching;
      if (current?.gameId === gameId && !this.#isBad(current.login) && eligibleFor(current.login).length) {
        return { ...current, campaignIds: eligibleFor(current.login) };
      }

      this.#setPhase('searching', `Looking for a live stream for ${this.#gameName(gameId)}…`);
      const streams = (await this.browser.findStreams(gameId)).filter((s) => !this.#isBad(s.login));
      const ranked = streams
        .map((s) => ({ ...s, campaignIds: eligibleFor(s.login) }))
        .filter((s) => s.campaignIds.length)
        .sort((a, b) => b.campaignIds.length - a.campaignIds.length || b.viewers - a.viewers);
      if (ranked.length) return { login: ranked[0].login, displayName: ranked[0].displayName, gameId, campaignIds: ranked[0].campaignIds };

      // Allow-listed campaigns often use small channels that don't make the
      // directory's first page, so check a few of them directly.
      const listed = [...new Set(campaigns.map((c) => this.store.channelRule(c)).filter((rule) => rule?.enabled).flatMap((rule) => rule.channels))]
        .filter((login) => !this.#isBad(login))
        .slice(0, MAX_ALLOWLIST_PROBES);
      for (const login of listed) {
        if (await this.browser.isChannelLive(login, gameId)) {
          return { login, displayName: login, gameId, campaignIds: eligibleFor(login) };
        }
      }
    }
    return null;
  }

  async #watchUntilNextRefresh() {
    const deadline = Date.now() + this.config.inventoryRefreshMinutes * MIN;
    while (Date.now() < deadline) {
      await this.#sleep(HEALTH_CHECK_MS);
      if (this.#woken) return;
      if (!(await this.#checkPlayer())) return;
      await this.#reloadPlayerIfDue();
    }
    this.#checkStall();
  }

  // Twitch's player can use more memory the longer it runs, so start it fresh now and then.
  async #reloadPlayerIfDue() {
    const w = this.watching;
    const everyMs = this.config.playerReloadHours * 60 * MIN;
    if (!everyMs || Date.now() - w.loadedAt < everyMs) return;
    this.log(`Reloading the stream on ${w.displayName} to free up memory.`);
    w.loadedAt = Date.now();
    w.lastVideoTime = null;
    w.badChecks = 0;
    w.reloaded = false;
    await this.browser.reloadPlayer();
  }

  // Returns false when we should stop watching this channel and re-plan.
  async #checkPlayer() {
    const w = this.watching;
    const health = await this.browser.playerHealth();
    const gap = Date.now() - w.lastCheck;
    // A long gap between checks means the computer was asleep. That time
    // earned nothing, so it mustn't count against the channel.
    const slept = gap > 4 * HEALTH_CHECK_MS;
    if (slept) {
      w.stallSince = Date.now();
      w.progressAtStart = this.store.progressSum(w.gameId);
      w.lastVideoTime = null;
      w.badChecks = 0;
    }
    w.lastCheck = Date.now();
    w.pageHidden = health.pageHidden;

    if (health.login !== w.login) {
      this.log(`Player left ${w.displayName} (raid or redirect to /${health.login}).`);
      this.watching = null;
      return false;
    }

    const game = this.store.games.get(w.gameId);
    const expectedName = game?.name ?? this.config.games.find((g) => g.id === w.gameId)?.name;
    const slugMatches = game?.slug && health.gameHref?.endsWith(`/${game.slug}`);
    const nameMatches = expectedName && health.gameText?.toLowerCase() === expectedName.toLowerCase();
    if (health.gameHref && !slugMatches && !nameMatches) {
      this.#markBad(w.login, 15, `${w.displayName} switched to ${health.gameText}`);
      return false;
    }

    const moving = health.videoTime != null && w.lastVideoTime != null && health.videoTime > w.lastVideoTime + 1;
    w.videoOk = moving || w.lastVideoTime == null;
    w.lastVideoTime = health.videoTime;
    w.badChecks = moving ? 0 : w.badChecks + 1;
    if (moving && !slept) this.onWatch(w.gameId, gap / MIN);
    this.onChange();
    if (w.badChecks >= 4) {
      if (!w.reloaded) {
        this.log(`Video on ${w.displayName} seems stuck, reloading.`, 'warn');
        w.reloaded = true;
        w.badChecks = 0;
        w.lastVideoTime = null;
        await this.browser.reloadPlayer();
      } else {
        this.#markBad(w.login, 15, `Video on ${w.displayName} isn't playing (offline?)`);
        return false;
      }
    }
    return true;
  }

  #checkStall() {
    const w = this.watching;
    if (!w || Date.now() - w.stallSince < STALL_MS || this.lastInventoryRefresh < w.stallSince + STALL_MS - 5 * MIN) return;
    const known = w.campaignIds.some((id) => this.store.campaigns.get(id)?.dropIds.length);
    if (known && this.store.progressSum(w.gameId) <= w.progressAtStart) {
      this.#markBad(w.login, 60, `No drop progress after ${Math.round((Date.now() - w.stallSince) / MIN)} min on ${w.displayName}`);
    } else {
      w.stallSince = Date.now();
      w.progressAtStart = this.store.progressSum(w.gameId);
    }
  }

  #markBad(login, minutes, reason) {
    this.#bad.set(login, Date.now() + minutes * MIN);
    this.log(`${reason}; skipping it for ${minutes} min.`, 'warn');
    if (this.watching?.login === login) this.watching = null;
  }

  #isBad(login) {
    const until = this.#bad.get(login);
    return until != null && until > Date.now();
  }

  async #stopWatching() {
    // A redirect or a bad channel may have cleared the target while the tab still plays.
    if (this.watching) this.log(`Stopped watching ${this.watching.displayName}.`);
    this.watching = null;
    await this.browser.stopWatching();
  }

  #gameName(gameId) {
    return this.store.games.get(gameId)?.name ?? this.config.games.find((g) => g.id === gameId)?.name ?? gameId;
  }

  #gameBoxArt(gameId) {
    return this.store.games.get(gameId)?.boxArtURL ?? this.config.games.find((g) => g.id === gameId)?.boxArtURL ?? null;
  }
}

function formatTime(ms) {
  return new Date(ms).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
