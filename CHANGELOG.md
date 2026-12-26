# Changelog

Each version is published on the [Releases page](https://github.com/gvrxx/twitch-drops-farmer/releases), with a Docker image tagged the same. The version the app is running shows next to its name on the dashboard.

## 1.2.6 (2026-12-26)

- Reserve **Queued** for games with a farming target. The dashboard identifies public listings, completed campaigns and subscription-only rewards separately.
- Match public rewards against the signed-in account's Twitch claim history, including after a completed campaign disappears from inventory. Historical campaign references no longer start stream trials.
- Skip subscription-only rewards when selecting a stream to watch.

## 1.2.5 (2026-12-18)

- Recognize claims confirmed in Twitch's earned rewards history, so matching drops can move from **Awaiting claim** to **Claimed**.
- Match earned rewards to their Twitch campaign. When multiple tiers share a reward, wait for confirmation of the individual drop.

## 1.2.4 (2026-12-18)

- Selected games show **Farming** in green and **Complete** in blue in both dashboard themes.
- Fully watched drops show **Awaiting claim** until Twitch confirms the reward. The farmer keeps checking inventory even when the next reward starts later.
- Games listed by DropsAlerts wait for their own automatic stream check before asking you to verify drops. A failed inventory check no longer triggers a verification alert or a 24-hour cooldown.
- Game posters stay loaded during progress and countdown updates.

## 1.2.3 (2026-12-18)

- Switching Twitch accounts clears the previous account's live progress, claimed rewards and campaign eligibility. Saved History stays intact.
- History and Discord now include drops claimed on the first inventory check. The app waits for Twitch to confirm each claim and skips buttons it cannot click.
- The farmer updates its schedule when DropsAlerts corrects a watch requirement. Twitch requirements take precedence. Individual reward windows now determine when to start watching and when to wake dormant games.
- Late inventory updates no longer roll back live progress or confirmed claims for the same drop instance.
- Settings and History keep a backup of the previous valid version. The app preserves damaged files and reports recovery or save problems in Activity.
- DropsAlerts retains failed checks, manual refresh cooldowns and retry deadlines across restarts.

## 1.2.2 (2026-12-16)

- See DropsAlerts connection status, active and upcoming campaign totals, new campaigns today, and the next check countdown.
- Refresh DropsAlerts manually and expand History to review recent checks and seven days of discoveries. Newly active campaigns have a NEW badge for 24 hours.

## 1.2.1 (2026-12-16)

- Load sharper Twitch posters for the card size and screen density, even when a saved game has a tiny thumbnail. Fall back to the original artwork if the larger image is unavailable.

## 1.2.0 (2026-12-16)

### Campaign discovery

- Discover active and upcoming campaigns through DropsAlerts every five minutes. While the public catalogue or a usable cache is available, the app skips the full Twitch campaign page that can fail integrity checks.
- See separate indicators for DropsAlerts and Twitch inventory. Rewards are matched by drop ID, and Twitch still confirms personal progress and claims.
- Enable optional Discord notifications for new campaigns on selected games with `DISCORD_NOTIFY_CAMPAIGNS=true`.

### Dashboard

- See today's claims, total watch time and remaining tracked rewards. Filter games by active, upcoming, completed or unlinked status.
- Click compact game cards to expand drops. Collapsed cards show progress toward the closest reward. Deadlines under 24 hours are highlighted.
- Drag the six-dot handles to set priorities, or focus a handle and use the Up and Down keys. In deadline mode, custom priorities break ties.
- Choose Dark, Light or System. The dashboard starts in dark mode and remembers your choice in each browser.

### Fixes and upgrading

- Stop playback when a channel redirects, changes category or fails and there is no replacement.
- Preserve rapid game selections and keyboard focus across updates. Skip unfinishable campaigns in the displayed farming order and distinguish missed deadlines from earned rewards.
- On Unraid, keep your existing `/data` mapping. DropsAlerts is enabled by default and needs no API key or new port. Set `DROPS_ALERTS=false` to use Twitch alone.

## 1.1.2 (2026-12-01)

- **Claimed drop progress bars:** Claimed drops now render a full (100% green) progress bar even when Twitch no longer reports watched minutes for completed drops.
- **Native Unraid template:** Added `unraid-template.xml` so Unraid can install and update the container natively from the Docker tab without a User Script.

## 1.1.1 (2026-12-01)

Fixes false-positive "Drops live" alerts on games without active campaigns.

- **Fixed unfiltered redirect leak in `findStreams()`:** Resets the stream timestamp cutoff after Twitch redirects `/directory/game/<name>` to `/directory/category/<slug>` (which strips `?filter=drops`), requires `filter=drops` on the final URL, and ignores sidebar followed/recommended streams outside `Game.streams`.
- **Tamed fake `DropsEnabled` freeform tags:** Because Twitch's `?filter=drops` matches streamers who manually leave the `DropsEnabled` tag on permanently, Discord kickstart pings are now opt-in (`DISCORD_NOTIFY_KICKSTART=true`, default `false` — auto-start and claimed-drop pings stay on by default). Dashboard hints now say **Possible Drops — verify on Twitch** with a **Check Campaigns** button and **Snooze 7 days**.

## 1.1.0 (2026-12-01)

Smart kickstart detection and Discord webhook notifications while Twitch blocks `/drops/campaigns`.

- **Live Drops detection & 10-minute auto-try probe:** When Twitch refuses the full campaign list, the app checks Twitch's `?filter=drops` category directory for selected games not yet in your inventory. When idle, it watches the top live Drops stream for up to 10 minutes (with stream failover if a channel raids or goes offline) to see if drops start automatically; if busy farming another game, it never interrupts the active stream.
- **Discord webhook alerts (`DISCORD_WEBHOOK_URL`):** Sends deduplicated Discord embeds (72-hour cooldown per game) with a direct stream link when a manual kickstart is needed, green embeds when a probe auto-starts farming, and optional claimed-drop notifications (`DISCORD_NOTIFY_CLAIMS=true` by default). Includes a **Test Discord** button on the dashboard header.
- **Dashboard kickstart controls & atomic persistence:** Games needing a kickstart show an amber callout with **Open streamer** and **Snooze 3 days** buttons. Probe, alert, snooze, and completed-campaign timestamps are saved atomically in `history.json` across restarts.

## 1.0.5 (2026-11-21)

The first public release.

> **Partly blocked:** since Nov 14, 2026 Twitch refuses to send the full drop campaigns list to automated browsers. Campaigns you've already started (they show in your Twitch inventory) are still farmed. See the README.

- Earns drops for the games you pick by playing one eligible stream at a time, muted at 160p, and claims finished drops.
- Local dashboard: game search, farming order, drop progress, Needs linking list, history of claimed drops and watch time, and activity log. A divider labelled "Other games with drops" separates your selected games from the rest.
- Farms the campaign that ends soonest first by default, or in your own order.
- Dormant mode: games with nothing to earn are rechecked every 3 days, or soon after an announced event starts. While Twitch blocks the campaign list, selected games with nothing visible show "Can't see its campaigns" and are rechecked every 30 minutes.
- When Twitch refuses the campaign list, the dashboard shows **Blocked by Twitch**, or a yellow note if campaigns from your inventory are still being farmed. The activity log is kept in `activity.log` across restarts.
- Sign-in in a normal browser: `login.command` on macOS, `login.bat` on Windows, and a sign-in window in the browser view on Docker.
- Remembers claimed drops after a restart, reloads the stream every 4 hours, and copes with the computer sleeping.
- Runs on macOS, Windows 11 and Docker, with tests on all three in CI.
- Unraid: a published image at `ghcr.io/gvrxx/twitch-drops-farmer`, **WebUI** in the container's menu, an app icon in the Docker tab, and one-click updates with the User Scripts plugin (see the README).
