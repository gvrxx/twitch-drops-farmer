import { publicWatchFrom } from './catalog.js';

// Collects Drops data out of the GraphQL responses that Twitch's own web pages
// make. We never call Twitch's private API ourselves; we only read what the
// site already loads, matching objects by their __typename so that renamed
// operations or reshuffled queries keep working.

export class Store {
  #listings = new Map();
  #earnedBenefits = new Map(); // campaign ID -> claimed benefit IDs
  inventoryReads = 0; // successful inventory payloads, including an empty inventory
  campaigns = new Map(); // id -> campaign
  drops = new Map(); // id -> drop
  games = new Map(); // id -> { id, name, slug, boxArtURL }
  streams = new Map(); // login -> live stream seen in a directory listing
  channels = new Map(); // login -> { live, gameId, seenAt } from a channel page
  user = null;
  lastSearch = null; // { at, games } from the most recent category search page
  rewards = new Map(); // benefit id -> time last awarded, from the inventory's claimed list
  refusals = new Map(); // data path Twitch refused with a failed integrity check -> when it last did
  onChange = () => {};
  onAccountChange = () => {};

  // Only enrich campaigns actually observed on Twitch. A public listing alone
  // cannot create a personal drop, claim, account link or progress record.
  setListings(entries) {
    this.#listings = new Map(entries.map((c) => [c.id, c]));
    const changed = new Set();
    for (const campaign of this.campaigns.values()) {
      this.#fillMetadata(campaign);
      for (const drop of this.campaignDrops(campaign)) {
        const previous = drop.required;
        this.#updateRequirements(drop);
        if (previous !== drop.required) changed.add(campaign.gameId);
      }
    }
    return changed;
  }

  #fillMetadata(campaign) {
    const listing = this.#listings.get(campaign.id);
    if (!listing || (campaign.gameId && campaign.gameId !== listing.gameId)) return;
    campaign.gameId ??= listing.gameId;
    campaign.name ??= listing.name;
    campaign.startAt ??= new Date(listing.start).toISOString();
    campaign.endAt ??= new Date(listing.end).toISOString();
    this.seedGames([{ id: listing.gameId, name: listing.gameName, boxArtURL: listing.boxArtURL }]);
  }

  #listedReward(drop) {
    const listing = this.#listings.get(drop.campaignId);
    if (!listing || listing.gameId !== this.campaigns.get(drop.campaignId)?.gameId) return;
    return listing.drops.find(d => d.id === drop.id);
  }

  // Match inventory awards after a completed campaign disappears from Twitch's in-progress list.
  #listingClaimed(listing, drop) {
    const ids = drop.benefitIds;
    if (!drop.id || !ids?.length || listing.drops.some(other =>
      other !== drop && other.benefitIds?.some(id => ids.includes(id)))) return false;
    const earned = this.#earnedBenefits.get(listing.id);
    return ids.every(id => {
      const awarded = this.rewards.get(id);
      return earned?.has(id) || (awarded >= (drop.start ?? listing.start) && awarded <= (drop.end ?? listing.end));
    });
  }

  listingForAccount(listing) {
    if (!this.rewards.size && !this.#earnedBenefits.has(listing.id)) return listing;
    return { ...listing, drops: listing.drops.map(d => this.#listingClaimed(listing, d) ? { ...d, claimed: true } : d) };
  }

  // Keep Twitch's values separate so a corrected or removed listing replaces only public hints.
  #updateRequirements(drop) {
    const reward = this.#listedReward(drop);
    drop.required = drop.twitchRequired ?? (reward?.minutes || reward?.subs ? reward.minutes : undefined);
    drop.subs = drop.twitchSubs ?? reward?.subs;
  }

  channelRule(campaign) {
    if (campaign.allow) return campaign.allow;
    const listing = this.#listings.get(campaign.id);
    if (listing?.gameId === campaign.gameId && listing?.restricted) {
      return { enabled: true, channels: listing.channels };
    }
    return null;
  }

  ingest(json) {
    this.#walk(json, null);
    this.#applyRewards();
    this.onChange();
  }

  // Ensures configured games are known by name after a restart even when Twitch refuses /drops/campaigns.
  seedGames(games = []) {
    for (const g of games) {
      if (!g?.id) continue;
      const prev = this.games.get(g.id) ?? { id: g.id };
      this.games.set(g.id, {
        ...prev,
        name: prev.name ?? g.name,
        boxArtURL: prev.boxArtURL ?? g.boxArtURL,
      });
    }
  }

  #recordReward(reward) {
    const id = reward?.benefit?.id ?? reward?.id;
    const at = Date.parse(reward?.lastAwardedAt);
    if (id && Number.isFinite(at)) this.rewards.set(id, Math.max(this.rewards.get(id) ?? 0, at));
  }

  // Once every drop in a campaign is claimed, Twitch drops the campaign from the
  // inventory's in-progress list, so a fresh start can't see those drops were
  // claimed. Use the campaign's earned rewards or dated awards from inventory.
  #applyRewards() {
    if (!this.rewards.size && !this.#earnedBenefits.size) return;
    for (const drop of this.drops.values()) {
      if (drop.claimed || !drop.benefitIds?.length) continue;
      const campaign = this.campaigns.get(drop.campaignId);
      const earned = this.#earnedBenefits.get(drop.campaignId);
      if (campaign && earned && drop.benefitIds.every(id => earned.has(id))) {
        // An award for a shared benefit cannot identify which tier was claimed.
        const shared = this.campaignDrops(campaign).some(other =>
          other.id !== drop.id && other.benefitIds?.some(id => drop.benefitIds.includes(id)));
        if (!shared) {
          drop.claimed = true;
          continue;
        }
      }
      const start = Date.parse(drop.startAt ?? campaign?.startAt);
      if (Number.isFinite(start) && drop.benefitIds.every(id => this.rewards.get(id) >= start)) drop.claimed = true;
    }
  }

  // Live progress pushed over the player page's websocket.
  applyProgress(dropId, current, required) {
    const drop = this.drops.get(dropId);
    if (!drop) return false;
    drop.current = Math.max(drop.current ?? 0, current);
    if (required) {
      drop.twitchRequired = required;
      this.#updateRequirements(drop);
    }
    this.onChange();
    return true;
  }

  #walk(node, campaignId, inDirectoryStreams = false) {
    if (Array.isArray(node)) {
      for (const item of node) this.#walk(item, campaignId, inDirectoryStreams);
      return;
    }
    if (!node || typeof node !== 'object') return;

    const type = node.__typename;
    if (Array.isArray(node.currentUser?.inventory?.dropCampaignsInProgress)) this.inventoryReads++;
    // Twitch answers some requests from automated browsers with this error instead of data.
    if (Array.isArray(node.errors)) {
      for (const e of node.errors) {
        if (e?.extensions?.code === 'IntegrityCheckFailed') this.refusals.set((e.path ?? []).join('.'), Date.now());
      }
    }
    if (type === 'SearchForResultGames') {
      const games = (node.edges ?? []).map((e) => e?.item).filter((g) => g?.id);
      this.lastSearch = {
        at: Date.now(),
        games: games.map((g) => ({ id: g.id, name: g.displayName ?? g.name, boxArtURL: g.boxArtURL ?? null })),
      };
    }
    if (node.currentUser?.id) {
      const u = node.currentUser;
      if (this.user && this.user.id !== u.id) {
        this.campaigns.clear();
        this.drops.clear();
        this.rewards.clear();
        this.#earnedBenefits.clear();
        this.user = null;
        this.onAccountChange();
      }
      const login = u.login ?? this.user?.login;
      this.user = { id: u.id, login, displayName: u.displayName ?? this.user?.displayName ?? login };
    }
    // Inventory can return award IDs and timestamps without a UserDropReward type.
    const inventory = node.currentUser?.inventory;
    const edges = inventory?.gameEventDropsConnection?.edges;
    if (Array.isArray(edges)) for (const edge of edges) this.#recordReward(edge?.node);
    if (Array.isArray(inventory?.gameEventDrops)) for (const reward of inventory.gameEventDrops) this.#recordReward(reward);
    const earned = inventory?.earnedDropRewards?.edges;
    if (Array.isArray(earned)) for (const edge of earned) {
      const reward = edge?.node;
      const campaign = reward?.campaign?.id;
      const benefit = reward?.item?.id ?? reward?.id;
      if (reward?.status !== 'CLAIMED' || !campaign || !benefit) continue;
      if (!this.#earnedBenefits.has(campaign)) this.#earnedBenefits.set(campaign, new Set());
      this.#earnedBenefits.get(campaign).add(benefit);
    }
    if (type === 'UserDropReward') this.#recordReward(node);
    if (node.id && (type === 'DropCampaign' || 'timeBasedDrops' in node)) {
      this.#mergeCampaign(node);
      campaignId = node.id;
    } else if (node.id && (type === 'TimeBasedDrop' || 'requiredMinutesWatched' in node)) {
      this.#mergeDrop(node, campaignId ?? node.campaign?.id);
    } else if ('dropID' in node && 'currentMinutesWatched' in node) {
      // DropCurrentSession: progress for the drop being earned on this channel.
      if (node.dropID) this.applyProgress(node.dropID, node.currentMinutesWatched, node.requiredMinutesWatched);
    } else if (type === 'Game' && node.id) {
      this.#mergeGame(node);
    } else if (inDirectoryStreams && type === 'Stream' && node.broadcaster?.login && node.type === 'live') {
      this.streams.set(node.broadcaster.login.toLowerCase(), {
        login: node.broadcaster.login.toLowerCase(),
        displayName: node.broadcaster.displayName ?? node.broadcaster.login,
        viewers: node.viewersCount ?? 0,
        gameId: node.game?.id ?? null,
        seenAt: Date.now(),
      });
    } else if (node.login && 'stream' in node) {
      const login = node.login.toLowerCase();
      const prev = this.channels.get(login);
      this.channels.set(login, {
        live: !!node.stream,
        gameId: node.stream?.game?.id ?? (node.stream ? prev?.gameId ?? null : null),
        seenAt: Date.now(),
      });
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === 'timeBasedDrops') continue;
      // Campaign references inside award history are receipts, not current campaigns.
      if (key === 'earnedDropRewards' || key === 'gameEventDropsConnection' || key === 'gameEventDrops') continue;
      const dirStreams = inDirectoryStreams || (type === 'Game' && key === 'streams');
      if (value && typeof value === 'object') this.#walk(value, campaignId, dirStreams);
    }
  }

  #mergeGame(g) {
    const prev = this.games.get(g.id) ?? { id: g.id };
    this.games.set(g.id, {
      ...prev,
      name: g.displayName ?? g.name ?? prev.name,
      slug: g.slug ?? prev.slug,
      boxArtURL: g.boxArtURL ?? g.avatarURL ?? prev.boxArtURL,
    });
  }

  #mergeCampaign(c) {
    const prev = this.campaigns.get(c.id) ?? { id: c.id, dropIds: [] };
    const next = { ...prev };
    for (const key of ['name', 'status', 'startAt', 'endAt', 'accountLinkURL', 'imageURL', 'detailsURL']) {
      if (c[key] !== undefined) next[key] = c[key];
    }
    if (c.game?.id) {
      this.#mergeGame(c.game);
      next.gameId = c.game.id;
    }
    if (c.self && 'isAccountConnected' in c.self) next.accountConnected = c.self.isAccountConnected;
    if (c.allow !== undefined) {
      const channels = c.allow?.channels ?? [];
      next.allow = {
        enabled: !!c.allow?.isEnabled && channels.length > 0,
        channels: channels.map((ch) => (ch.name ?? ch.login ?? '').toLowerCase()).filter(Boolean),
      };
    }
    this.#fillMetadata(next);
    this.campaigns.set(c.id, next);
    if (Array.isArray(c.timeBasedDrops)) {
      next.dropIds = c.timeBasedDrops.map((d) => d.id);
      for (const d of c.timeBasedDrops) this.#mergeDrop(d, c.id);
    }
  }

  #mergeDrop(d, campaignId) {
    const prev = this.drops.get(d.id) ?? { id: d.id, current: 0, claimed: false };
    const benefit = d.benefitEdges?.[0]?.benefit;
    const next = {
      ...prev,
      campaignId: campaignId ?? prev.campaignId,
      name: d.name ?? prev.name,
      twitchRequired: d.requiredMinutesWatched ?? prev.twitchRequired,
      twitchSubs: d.requiredSubs ?? prev.twitchSubs,
      startAt: d.startAt ?? prev.startAt,
      endAt: d.endAt ?? prev.endAt,
      benefit: benefit?.name ?? prev.benefit,
      image: benefit?.imageAssetURL ?? prev.image,
    };
    const benefitIds = (d.benefitEdges ?? []).map((e) => e?.benefit?.id).filter(Boolean);
    if (benefitIds.length) next.benefitIds = benefitIds;
    if (d.self) {
      // A late inventory snapshot must not undo newer live progress or a claim.
      // An ID appearing for the first time is not evidence of a reset.
      const instance = d.self.dropInstanceID;
      const restarted = prev.instanceId && instance && prev.instanceId !== instance;
      const minutes = d.self.currentMinutesWatched ?? 0;
      next.current = restarted ? minutes : Math.max(prev.current, minutes);
      next.claimed = (!restarted && prev.claimed) || d.self.isClaimed === true;
      next.instanceId = instance || prev.instanceId;
    }
    this.#updateRequirements(next);
    this.drops.set(d.id, next);
    if (next.campaignId) {
      const campaign = this.campaigns.get(next.campaignId);
      if (campaign && !campaign.dropIds.includes(d.id)) campaign.dropIds.push(d.id);
    }
  }

  // ---- derived views ----

  // True when Twitch refused the drop campaigns list at or after `since`.
  campaignsRefusedSince(since) {
    for (const [path, at] of this.refusals) if (at >= since && /(^|\.)dropCampaigns$/.test(path)) return true;
    return false;
  }

  campaignDrops(campaign) {
    return campaign.dropIds.map(id => this.drops.get(id)).filter(Boolean).map(d => {
      if (d.claimed || d.benefitIds?.length) return d;
      const reward = this.#listedReward(d);
      return reward && this.#listingClaimed(this.#listings.get(campaign.id), reward) ? { ...d, claimed: true } : d;
    });
  }

  isActive(campaign, now = Date.now()) {
    if (campaign.status && campaign.status !== 'ACTIVE') return false;
    if (campaign.startAt && Date.parse(campaign.startAt) > now) return false;
    if (campaign.endAt && Date.parse(campaign.endAt) <= now) return false;
    return true;
  }

  // Earliest time watching can still earn this drop. Twitch dates take precedence
  // over matching public metadata, which may change between catalogue scans.
  #watchFrom(campaign, d, now) {
    if (d.subs && !d.required) return null;
    if (d.claimed || (d.required != null && d.current >= d.required)) return null;
    const reward = this.#listedReward(d);
    const start = d.startAt ? Date.parse(d.startAt) : reward?.start;
    const end = d.endAt ? Date.parse(d.endAt) : reward?.end;
    const from = Math.max(now, Number.isFinite(start) ? start : now);
    const until = Math.min(end ?? Infinity, campaign.endAt ? Date.parse(campaign.endAt) : Infinity);
    if (until <= from || (d.required != null && until - from < (d.required - d.current) * 60_000)) return null;
    return from;
  }

  pendingDrops(campaign, now = Date.now()) {
    return this.campaignDrops(campaign).filter(d => d.required != null && this.#watchFrom(campaign, d, now) === now);
  }

  // A campaign can arrive before its drop list. Preserve the existing fallback
  // when neither source knows its requirements.
  #undetailedStart(c, now) {
    const listing = this.#listings.get(c.id);
    return listing && listing.gameId === c.gameId && listing.drops.length ? publicWatchFrom(this.listingForAccount(listing), now) : now;
  }

  nextDropStart(gameId, now = Date.now()) {
    let next = Infinity;
    for (const c of this.campaigns.values()) {
      if (c.gameId !== gameId || c.accountConnected === false || !this.isActive(c, now)) continue;
      if (!c.dropIds.length) {
        const from = this.#undetailedStart(c, now);
        if (from > now) next = Math.min(next, from);
      }
      for (const d of this.campaignDrops(c)) {
        const from = this.#watchFrom(c, d, now);
        if (from != null && from > now) next = Math.min(next, from);
      }
    }
    return next;
  }

  // Active, linked campaigns for a game that still have something to earn.
  // Campaigns whose drop details we haven't seen yet count as farmable.
  farmableCampaigns(gameId, now = Date.now()) {
    return [...this.campaigns.values()]
      .filter((c) => c.gameId === gameId && this.isActive(c, now) && c.accountConnected !== false)
      .filter((c) => c.dropIds.length
        ? this.campaignDrops(c).some(d => this.#watchFrom(c, d, now) === now)
        : this.#undetailedStart(c, now) === now)
      .sort((a, b) => Date.parse(a.endAt ?? 0) - Date.parse(b.endAt ?? 0));
  }

  // Why a game has nothing to farm right now.
  dormantReason(gameId, now = Date.now()) {
    const active = [...this.campaigns.values()].filter((c) => c.gameId === gameId && this.isActive(c, now));
    if (active.length === 0) return 'No active event';
    const remaining = active.filter((c) => c.accountConnected !== false)
      .flatMap((c) => this.campaignDrops(c)).filter((d) => !d.claimed);
    if (remaining.some(d => !d.subs && d.required > 0 && d.current >= d.required)) return 'Awaiting claim confirmation';
    if (remaining.some(d => d.current < d.required)) return 'Not enough time left';
    if (remaining.length && remaining.every(d => d.subs && !d.required)) return 'Subscription required';
    return active.some((c) => c.accountConnected === false) ? 'Game account not linked' : 'All drops earned';
  }

  // When the game's next announced campaign starts, if one has been announced.
  nextCampaignStart(gameId, now = Date.now()) {
    const starts = [...this.campaigns.values()]
      .filter((c) => c.gameId === gameId && c.status === 'UPCOMING' && c.accountConnected !== false)
      .map((c) => Date.parse(c.startAt))
      .filter((t) => t > now);
    return starts.length ? Math.min(...starts) : null;
  }

  channelAllowed(campaign, login) {
    const rule = this.channelRule(campaign);
    return !rule?.enabled || rule.channels.includes(login);
  }

  progressSum(gameId) {
    let sum = 0;
    for (const c of this.campaigns.values()) {
      if (c.gameId !== gameId) continue;
      for (const d of this.campaignDrops(c)) sum += d.current ?? 0;
    }
    return sum;
  }
}
