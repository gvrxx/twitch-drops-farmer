# Drops Farmer

Earns Twitch Drops for the games you pick. It plays one eligible stream at a time in a real browser window (muted, 160p), moves to a new channel when a stream ends, raids away or changes game, and claims finished drops for you. You control it from a dashboard in your web browser.

> **Campaign discovery** uses the [DropsAlerts catalogue](https://dropsalerts.com/docs) by default. It refreshes every five minutes. Twitch inventory supplies personal progress and claims.

> **Account risk:** automating watch time is against Twitch's Terms of Service. This tool keeps close to normal viewing (one real stream, no spoofed requests), but your account is still at risk. Use it at your own discretion.

## Contents

- [Project status](#project-status)
- [What you need](#what-you-need)
- [Install on Windows 11](#install-on-windows-11)
- [Install on macOS](#install-on-macos)
- [Install on Linux desktop](#install-on-linux-desktop)
- [Install on Unraid (Docker)](#install-on-unraid-docker)
- [First-time setup](#first-time-setup)
- [Using the dashboard](#using-the-dashboard)
- [Dormant mode](#dormant-mode)
- [Check that it works](#check-that-it-works)
- [Stop, start and update](#stop-start-and-update)
- [Troubleshooting](#troubleshooting)
- [Settings](#settings)
- [How it works](#how-it-works)
- [Uninstall](#uninstall)
- [Development](#development)
- [Versions](#versions)
- [Project history](docs/PROJECT-HISTORY.md)

## Project status

The dashboard shows the catalogue and Twitch inventory separately. A public campaign can appear before you have started it. Check Twitch for your account’s eligibility and progress. See [campaign discovery](#campaign-discovery).

The full cycle worked on macOS with a real Twitch account: sign in, find a stream, earn minutes, and claim a drop. It also runs on Unraid with Docker. Windows needs more testing. See the [project history](docs/PROJECT-HISTORY.md) for details.

| Part | Status |
| --- | --- |
| Signing in with a normal browser, then the app reusing that login | Works on macOS |
| Reading campaigns, drop lists and progress | Works on macOS |
| Finding live Drops streams and playing them muted at 160p | Works on macOS |
| Earning watch time and auto-claiming drops | Works on macOS |
| Dormant mode and adding games with no event | Automated tests simulate the three-day recheck. |
| Windows | Starts and reaches sign-in in automated tests. Not tried with a real account. |
| Docker | Runs on Unraid from the published image (Nov 21, 2026): signing in through the browser view, farming a started campaign, claiming drops, the WebUI link and one-click updates all work. |
| Stream reload for long runs | Works on macOS |
| Minimized browser that doesn't take focus | Works on macOS. The stream keeps playing and earning while minimized. Not tried on Windows. |
| Surviving the computer sleeping | Works on macOS. Nothing is earned while asleep, and it picks up again on wake. |
| Running for days without a restart | **Not tested** |

Your account is still at risk, as noted above. Twitch refuses logins in automated browsers, so it may also reject the saved session in future.

## What you need

| Requirement | Details |
| --- | --- |
| Twitch account | You log in yourself in the browser window the app opens. |
| [Node.js](https://nodejs.org) 20 or newer | Runs the app. The LTS version is fine. Not needed for Docker. |
| Playwright | Controls the browser. It's the only code dependency, and it installs automatically. |
| Browser | Windows uses the installed Microsoft Edge. macOS uses Google Chrome if it's installed. Otherwise a Chromium copy downloads automatically and is used instead. Either way it has its own profile, separate from your normal logins. |
| Disk space | About 500 MB for Chromium and dependencies. |
| Memory | Expect roughly 0.5–1 GB of RAM while it's watching. |
| Internet | Enough for a 160p stream, around 0.5 Mbit/s. |
| Docker (Unraid only) | Enabled under **Settings → Docker** in Unraid. |

The computer must stay awake and online while farming.

## Install on Windows 11

### 1. Install Node.js

Open **Terminal** or **PowerShell** and run:

```powershell
winget install OpenJS.NodeJS.LTS
```

You can also use the LTS installer from [nodejs.org](https://nodejs.org). Close the terminal afterwards so the new install is picked up.

### 2. Download the project

1. Open https://github.com/gvrxx/twitch-drops-farmer.
2. Click **Code → Download ZIP**.
3. Right-click the ZIP, choose **Extract All**, and pick a folder such as `C:\Tools`.

### 3. Sign in to Twitch

Twitch refuses logins in the app's automated browser, so you sign in once in a normal window first.

1. Open the extracted `twitch-drops-farmer-main` folder.
2. Double-click `login.bat`. If you see **Windows protected your PC**, click **More info → Run anyway**.
3. Log in to Twitch in the Microsoft Edge window that opens, including any 2FA or cookie prompts. It has its own profile, so your normal Edge logins aren't touched.
4. Close that Edge window. The black terminal window will say `Done`, and you can close it too.

### 4. Start it

Double-click `start.bat`. The first start takes a few minutes while it installs dependencies and downloads Chromium.

When it's done, the dashboard opens in your default web browser and Edge starts minimized in the taskbar. Keep Edge and the black terminal window open, then continue with [First-time setup](#first-time-setup).

### Keep the PC awake

In **Settings → System → Power**, set the sleep timeout to **Never** while you're farming.

## Install on macOS

Works on Apple silicon and Intel Macs.

### 1. Install Node.js and Chrome

Use the LTS installer from [nodejs.org](https://nodejs.org). If you have Homebrew, you can run this instead:

```bash
brew install node
```

Also install [Google Chrome](https://www.google.com/chrome/) in your Applications folder, because Twitch may refuse logins from the bundled Chromium.

### 2. Download the project

1. Open https://github.com/gvrxx/twitch-drops-farmer.
2. Click **Code → Download ZIP**.
3. Double-click the ZIP in your Downloads folder to unzip it.

### 3. Sign in to Twitch

Twitch refuses logins in the app's automated browser, so you sign in once in a normal window first. Open **Terminal** and run these two commands:

```bash
cd ~/Downloads/twitch-drops-farmer-main
```

```bash
bash login.command
```

If you put the folder somewhere else, change the first command to match.

1. Log in to Twitch in the Chrome window that opens, including any 2FA or cookie prompts. It has its own profile, so you need to log in there even if your normal Chrome is signed in.
2. Click that window and press `Cmd+Q`. Closing the window isn't enough. If your normal Chrome is open too, make sure you quit the sign-in one.
3. Wait for Terminal to say `Done`.

### 4. Start it

In the same Terminal window, run:

```bash
bash start.command
```

Running these scripts with `bash` avoids the macOS block on downloaded scripts. The first start takes a few minutes while it installs dependencies and downloads Chromium.

When it's done, the dashboard opens in your default web browser and Chrome starts minimized in the Dock. Keep Chrome and Terminal open, then continue with [First-time setup](#first-time-setup).

### Keep the Mac awake

Start it like this to stop the Mac sleeping while it runs:

```bash
caffeinate -i bash start.command
```

On a laptop, keep it plugged in with the lid open. While the Mac sleeps, nothing is earned. The app picks up again by itself when it wakes, and the dashboard shows "Couldn't reach Twitch" warnings for that time.

## Install on Linux desktop

Install Node.js 20 or newer, then download or copy the project and run these from its folder:

```bash
npm install
```

```bash
npx playwright install --with-deps chromium
```

```bash
npm start
```

The `--with-deps` step installs the system libraries Chromium needs and may ask for your password.

Sign in with Google Chrome or Chromium installed on your system. Stop the app, run `npm run login`, log in, close the browser, then run `npm start` again. Open http://127.0.0.1:8411 yourself and continue with [First-time setup](#first-time-setup).

## Install on Unraid (Docker)

> On Unraid, DropsAlerts discovery uses the existing appdata volume. No new port, login or API key is required. See [campaign discovery](#campaign-discovery).

The container runs Chrome on a virtual screen, so Unraid doesn't need a monitor. It uses two ports:

- **8411:** the dashboard.
- **6080:** the *browser view*, which shows that virtual screen in your web browser. You use it to log in to Twitch.

Each release publishes a ready-made image, `ghcr.io/gvrxx/twitch-drops-farmer`, so Unraid doesn't need the source code or a build step. The image is for Intel and AMD processors, which is what Unraid servers use.

### 1. Download the image

Open the Unraid terminal (the `>_` icon at the top right) and run:

```bash
docker pull ghcr.io/gvrxx/twitch-drops-farmer:latest
```

### 2. Start the container

Change `TZ` to your timezone and `change-me` to a password of your own, then run:

```bash
docker run -d --name twitch-drops-farmer --restart unless-stopped --init --shm-size=1g -p 8411:8411 -p 6080:6080 -e TZ=Europe/London -e VNC_PASSWORD=change-me -e ALLOWED_HOSTS=tower,tower.local -v /mnt/user/appdata/twitch-drops-farmer:/data ghcr.io/gvrxx/twitch-drops-farmer:latest
```

The container appears in Unraid's **Docker** tab and restarts on its own after a reboot or crash. Settings and your Twitch login are stored in `/mnt/user/appdata/twitch-drops-farmer`.

`--shm-size=1g` is required because Chrome crashes with Docker's small default shared memory.

### 3. Log in

Twitch refuses logins in the app's automated browser, so when you're not logged in, the app closes it and opens a normal Chrome window in the browser view instead, just like the sign-in step on Windows and macOS.

1. Open `http://<unraid-ip>:8411`. The status shows **Login needed**.
2. Click **Browser view** and enter your password. Only its first 8 characters count.
3. Log in to Twitch in the Chrome window you see there, including any code Twitch sends you.
4. Close that Chrome window with the **X** at its top right, or click **Done signing in** on the dashboard.
5. The app starts its own browser again with your saved login. If you closed the window before you were logged in, the sign-in window opens again.
6. Continue with [First-time setup](#first-time-setup).

You only need to do this once. If your login expires later, the app opens the sign-in window again by itself.

### Using Docker Compose instead

If you have the *Docker Compose Manager* plugin, or `docker compose` on another Docker host, copy `.env.example` to `.env`, fill it in, and run this from the project folder. It builds the image from the source instead of downloading it:

```bash
docker compose up -d --build
```

### Building the image yourself

To build from the source instead of using the published image, copy the project folder to the server, for example to `/mnt/user/appdata/twitch-drops-farmer-src`, then run the command below. Use `twitch-drops-farmer` in place of the image name in the `docker run` command.

```bash
docker build -t twitch-drops-farmer /mnt/user/appdata/twitch-drops-farmer-src
```

### Docker security

- The browser view has access to your logged-in Twitch session, so always set a password.
- The dashboard has no password, so anyone on your network can open it.
- Don't forward ports 8411 or 6080 to the internet.
- Once you're logged in, you can recreate the container with `-e ENABLE_BROWSER_VIEW=false` to switch off port 6080.

| Variable | Default | Meaning |
| --- | --- | --- |
| `VNC_PASSWORD` | none | Browser view password. Only the first 8 characters count. |
| `ALLOWED_HOSTS` | none with `docker run`, `tower,tower.local` with Compose | Hostnames you use to reach the dashboard. IP addresses always work. |
| `ENABLE_BROWSER_VIEW` | `true` | Set to `false` to switch off port 6080. |
| `TZ` | `Etc/UTC` in Compose | Timezone for log timestamps. |
| `DROPS_ALERTS` | `true` | Set to `false` to disable public discovery and use only Twitch. |
| `DISCORD_NOTIFY_CAMPAIGNS` | `false` | Set to `true` for newly active DropsAlerts campaigns on selected games. Requires a webhook. |
| `DISCORD_WEBHOOK_URL` | none | Optional Discord webhook URL for auto-starts, claims and enabled alerts. |
| `DISCORD_NOTIFY_CLAIMS` | `true` | Set to `false` to skip claimed-drop Discord pings. |
| `DISCORD_NOTIFY_KICKSTART` | `false` | Set to `true` to also send Discord pings for unverified `?filter=drops` kickstart hints (off by default because some streamers leave the `DropsEnabled` tag on without an active campaign). |
| `DATA_PATH` | `/mnt/user/appdata/twitch-drops-farmer` | Compose only. Where settings and the browser profile are kept. |

## First-time setup

These steps are the same on every system, once you've signed in and started the app as described in your install guide.

1. **Wait for the games list.** The dashboard loads your active campaigns, which can take about a minute. Click **Refresh now** if the list stays empty.
2. **Pick your games.** Tick the games you want to farm. By default the app farms the campaign that ends soonest first, so nothing runs out while another game is being watched. To set the order yourself, change **Farm first** to **My order** and drag the six-dot handles. To add a game that isn't listed, such as one with no event right now, search for it in the box above the list and pick it from the suggestions.
3. **Link any game accounts.** Most campaigns need this. The **Needs linking** section lists every campaign waiting for a link, with your selected games first and in red. Click **Link account**, connect your account, then click **Refresh now**. Twitch doesn't award drops for unlinked campaigns, so the farmer skips them.

The farmer now starts on its own. Leave the app's browser running in the Dock or taskbar, because quitting it stops the app.

Only run one copy per Twitch account at a time. A second copy won't earn drops faster.

## Using the dashboard

Open http://127.0.0.1:8411 on the computer running the app, or `http://<unraid-ip>:8411` on Docker.

### What runs where

| Part | Where you see it | Can you close it? |
| --- | --- | --- |
| **Dashboard** | Your default browser, such as Waterfox or Safari | Yes. Farming continues; reopen the address any time. |
| **Stream** | Chrome on macOS, Edge on Windows, minimized | No. Quitting it stops the app. |
| **App** | The Terminal or black command window | No. Closing it stops everything. |

The app's browser uses its own profile, so your normal browsers, bookmarks and logins aren't touched. A dashboard tab opens each time you start the app, so close the old one if you restart. Chrome briefly appears at startup, then stays minimized and doesn't take focus. You can open it from the Dock or taskbar to see the stream.

| Status | Meaning |
| --- | --- |
| **Login needed** | Log in to Twitch in the browser window or browser view. |
| **Refreshing** | Loading your campaigns or inventory. |
| **Searching** | Looking for a live stream that counts. |
| **Farming** | Watching a stream. The channel and drop progress are shown below. |
| **Idle** | A selected game has drops, but no eligible stream is live. It checks again every 5 minutes. |
| **Dormant** | None of your selected games have drops to earn. See [Dormant mode](#dormant-mode). |
| **Awaiting Twitch progress** | The catalogue has loaded. Check your Twitch inventory for a started campaign. |
| **Blocked by Twitch** | Twitch declined the full list and no public catalogue or started campaigns are available. |
| **Paused** | You paused it. |

| Control | What it does |
| --- | --- |
| **Theme** | The dashboard starts in dark mode. Choose the moon for Dark, the sun for Light or the monitor for System to follow your device. Each browser remembers its own choice. |
| Checkbox | Choose which games to farm. The number before a selected game is its place in the farming order. |
| **Farm first** | **The campaign ending soonest** (default) uses your order to break deadline ties. **My order** follows your saved priorities. Drag the six-dot handle or focus it and use the Up and Down keys. Escape cancels a drag. Hidden games keep their positions when you reorder a filtered list. |
| **Game filters** | **Active** and **Upcoming** show games with current and scheduled campaigns. **Completed** requires all current rewards to be confirmed claimed. **Unlinked** shows games with an account connection issue. Games can match several filters. Choose **All** to clear the filter. Filtering doesn't change which games are farmed. |
| **Search box** | Finds any Twitch game as you type, including games with no event, and adds the one you pick. Results show whether a game has drops right now. |
| **Game and stream cards** | Click a selected game or the current stream to expand or collapse its drops. You can also focus the chevron and press Enter or Space. The browser remembers which lists you collapsed. |
| **Refresh now** | Rechecks Twitch inventory and the current selections. The public catalogue stays on its five-minute schedule. |
| **Refresh DropsAlerts** | Checks the public catalogue now and schedules the next automatic check five minutes later. Repeat clicks have a 30-second cooldown. The server honors longer retry delays from DropsAlerts. |
| **Pause / Resume** | Stops or restarts watching. The app stays open. |
| **Auto-claim** | Turns automatic claiming on or off. |
| **Browser view** | Docker only. Opens the virtual screen, where you sign in and can watch the stream. |
| **Done signing in** | Docker only, shown while the sign-in window is open. Closes it and starts farming with your saved login. |

**Dashboard statistics** use your browser's local day for **Claimed today** and the full saved history for **Total watched**. **Rewards left** counts unclaimed rewards in Twitch inventory for selected games, including those waiting for account linking. A dash means no personal progress data is available. The totals stay the same when you filter the list.

**Collapsed cards** show the watch time percentage for the closest unclaimed reward. Public listings alone have no personal progress bar. Campaign deadlines turn red with less than 24 hours left. Hover over the countdown to see the local end time.

**Needs linking** lists every active campaign that's skipped because your game account isn't linked. Selected games come first, in red; the button underneath shows the rest. Each row has a **Link account** button. Click **Refresh now** after linking.

**History** shows the drops claimed while the app was running, newest first, and how long each game was watched. Only time when the video was actually playing counts. It's saved in `history.json` in the project folder (the data folder on Docker), so it survives restarts. Drops claimed before the app first started aren't listed. Stop the app before removing history to start over.

**Recovery** keeps the previous valid version of changed settings and history in `config.json.bak` and `history.json.bak` alongside the originals. If a file is damaged, the app tries to preserve it as `<filename>.unreadable-<timestamp>`. It keeps usable entries or, if the file cannot be parsed, tries the backup. If it cannot preserve the damaged file, it disables writes to that file for the session. Check **Activity** for warnings. Before restarting, check free space and write permissions on the data folder. These backups do not include your Twitch login or replace a separate backup of the entire data folder.

**Activity** at the bottom shows what the app has been doing. Check it first if something looks wrong. It's also written to `activity.log` in the project folder (the data folder on Docker), so the last 200 lines are still there after a restart, and you can open the file to see what happened while you were away. Past 1 MB it's moved to `activity.old.log` and a new file starts.

### Campaign discovery

The dashboard lists active campaigns and upcoming start dates in local time. Select a game to see its reward artwork, watch times, subscription requirements and any channel restrictions. Click the **Other games** heading to collapse or expand the rest of the catalogue.

Every five minutes the server requests the same public [DropsAlerts feed](https://dropsalerts.com/docs) for everyone. It sends no Twitch login, cookies, account ID or game selections. The service sees the server’s public IP address. No API key is required. Set `DROPS_ALERTS=false` to use Twitch alone.

The server matches campaigns by game and campaign ID, then matches individual rewards by drop ID. It keeps entries that appear in only one source. A reward marked **Catalogue** shows public requirements while personal progress is unknown. Twitch supplies watched minutes, account links and claims. Check [Twitch campaigns](https://www.twitch.tv/drops/campaigns) and [inventory](https://www.twitch.tv/drops/inventory) if a listing stays unconfirmed.

The **DropsAlerts** panel shows active and upcoming campaign counts across all games, the last check time and a countdown to the next check. Open **History** in this panel to see the last 12 automatic and manual checks, including failures and checks that found nothing new. The panel shows the last successful update separately when the feed is unavailable or cached.

The first successful check establishes a baseline. After that, a campaign counts as new when DropsAlerts first reports it as active, including when an upcoming campaign starts. **New today** counts discoveries since midnight in your browser’s time zone. The **NEW** badge lasts 24 hours. History covers seven days of discoveries. Failed checks, manual cooldowns and provider retry deadlines also survive restarts. Discord notifications and Activity entries for new campaigns remain limited to selected games.

**Twitch inventory** shows when Twitch last returned inventory data. A failed check leaves the previous progress visible. While the catalogue or a usable cache is available, the app skips the full Twitch campaign page, including on manual refresh. If discovery is disabled or no usable catalogue remains, it falls back to Twitch’s campaign page.

On Unraid, the cache lives in `/data/dropsalerts.json` in the existing appdata volume. It survives container restarts. During an outage, the dashboard marks the list as cached, hides expired campaigns and drops the public list after 24 hours. Twitch checks continue independently. The app respects the provider’s retry interval.

Optional Discord campaign alerts cover newly active listings for games already selected. The first successful scan establishes a baseline without sending alerts. Later scans group new campaigns into one message. In an existing Unraid container, add the variable `DISCORD_NOTIFY_CAMPAIGNS` with value `true` to enable it alongside your configured webhook.

## Dormant mode

You can leave a game selected even when it has no event. A selected game goes dormant when there's nothing to earn, and a yellow **Dormant** or red **Not linked** badge appears beside its name. Hover over the badge, tap it or focus it with the keyboard to see the reason and next check time. A green **Farming** badge marks the game currently being watched.

| Reason | What to do |
| --- | --- |
| **No active event** | Nothing. It wakes when an event starts. |
| **Complete** (blue) | Twitch has confirmed all current drops as claimed. The game wakes when a new event starts. |
| **Awaiting claim** | Watch time is met. The farmer keeps checking inventory for confirmation. If auto-claim is off, claim the reward in [Twitch inventory](https://www.twitch.tv/drops/inventory). |
| **Verify drops** | Twitch hasn’t shown progress for the campaign. Check eligibility and account linking, then watch the suggested stream in your browser and click **Refresh now**. |
| **Waiting for next drop to start** | The campaign is active, but the next attainable reward has its own start time. The farmer rechecks when it opens. |
| **Not enough time left** | The remaining watch requirement exceeds the time left. The app skips the campaign. |
| **Queued** | The farmer has found a campaign it can farm for this game. |
| **Subscription required** | All remaining rewards require a subscription and have no watch-time requirement. |
| **Awaiting inventory** | A campaign is listed and the farmer is waiting for Twitch to confirm what this account can earn. |
| **No campaign listed** | The catalogue has no current listing for this game. You can leave it selected for future campaigns. |
| **Can't see its campaigns** | The Twitch fallback list is unavailable. The app will retry. |
| **Game account not linked** | Click **Link account**, then **Refresh now**. |

- **Other games keep going.** A new public campaign for a selected game wakes the idle farmer on the next catalogue update.
- **When every selected game is dormant,** the app stops watching and leaves Twitch's pages. It rechecks every 3 days.
- **Announced events are caught early.** If Twitch lists an upcoming event for a game, the app checks 5 minutes after it starts instead of waiting out the 3 days.
- **Check right away** with **Refresh now**.

The app and its browser window must stay open for rechecks to happen. Dormant state isn't saved, so restarting the app checks again immediately.

## Check that it works

Do this once before leaving it running:

1. Pick one game with an active campaign that isn't marked **Game account not linked**, ideally with a drop that needs little watch time.
2. Check that the game shows **1 active campaign** or more, and that its drops are listed.
3. Wait until the status shows **Farming** and **Video playing**.
4. Leave it for 15 minutes.
5. Check that the drop's minutes have gone up. The dashboard updates them about every 5 minutes.
6. When a drop finishes, check that **Activity** says it was claimed, then confirm it at https://www.twitch.tv/drops/inventory.

If any of these fail, keep the contents of **Activity**, as that's what's needed to fix it.

## Stop, start and update

### Windows and macOS

- **Stop:** click the terminal window and press `Ctrl+C`. On Windows, answer `Y` if it asks to terminate the batch job.
- **Start again:** run `start.bat` or `bash start.command` the same way as before.
- **Update:** download the new ZIP and unzip it to a new folder. Copy `config.json`, `history.json` and `browser-profile` from the old folder into the new one to keep your settings and login, then start it from the new folder.

### Docker

Stop or start it from Unraid's **Docker** tab.

#### One-click updates on Unraid

Set this up once, and updating is a single **Run Script** click from then on. The same script can update your other apps too: each app is one entry in it.

1. Install the **User Scripts** plugin from Unraid's **Apps** tab.
2. Go to **Settings → User Scripts**, click **Add New Script**, and name it `Update apps`.
3. Click the gear icon next to it, choose **Edit Script**, and replace everything with the contents of [`docker/unraid-update-all.sh`](docker/unraid-update-all.sh). In the Drops Farmer entry near the top, set `VNC_PASSWORD`, `TZ` and `ALLOWED_HOSTS` to the values you started the container with, then click **Save Changes**.

To update, go to **Settings → User Scripts** and click **Run Script** next to **Update apps**. For each app it downloads the newest version and restarts the container only if there's something new, then prints one line per app. To have it check by itself, set its schedule to **Scheduled Daily**.

The Drops Farmer entry also gives the container its icon in Unraid's Docker tab. Unraid loads it from the dashboard, using the server address the script finds.

To add another app, copy the Drops Farmer entry inside `apps() { ... }`, change the name, image and options to match how you'd start that container, and save.

The script is stored in plain text on the flash drive, including the browser view password, so don't share the flash drive's contents.

If you also update **private** images from GitHub with it, the script needs a GitHub token (classic) with only **read:packages**. Set `GITHUB_USER` in the script to your GitHub username, then save the token on the flash drive by running this in the Unraid terminal, pasting the token (nothing shows as you paste) and pressing Enter:

```bash
read -rs TOKEN && echo "$TOKEN" > /boot/config/drops-farmer-github-token && unset TOKEN && echo saved
```

The script logs in with it each time it runs. Without that file it skips the login, which is all public images need.

#### Updating by hand

Download the newest release, remove the old container, then run the `docker run` command from [step 3](#2-start-the-container) again:

```bash
docker pull ghcr.io/gvrxx/twitch-drops-farmer:latest
```

```bash
docker rm -f twitch-drops-farmer
```

Your settings and login stay in `/mnt/user/appdata/twitch-drops-farmer`. To stay on a particular version, use its number in place of `latest`, for example `ghcr.io/gvrxx/twitch-drops-farmer:1.0.5`.

## Versions

The dashboard shows the version it's running next to its name, for example **v1.0.5**. Click it to open the [Releases page](https://github.com/gvrxx/twitch-drops-farmer/releases), which lists every version with what changed. The same notes are in [CHANGELOG.md](CHANGELOG.md).

To hear about new versions, open the repository on GitHub, click **Watch → Custom**, and tick **Releases**.

To update on Windows or macOS, download the new version's ZIP from its release and follow [Stop, start and update](#stop-start-and-update). On Docker, see above.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| "Node.js 20 or newer is required" | Install Node.js, close the terminal, and try again. On Windows, sign out and back in if it still isn't found. |
| Twitch says your browser isn't supported at login | Twitch refuses logins in automated browsers. Stop the app, run `login.bat` or `bash login.command`, sign in there, then start the app again. |
| Twitch inventory unavailable | The latest inventory check failed. The dashboard keeps the last confirmed progress. Check sign-in and click **Refresh now**. |
| DropsAlerts unavailable | Check that the container can reach `https://dropsalerts.com` over HTTPS. Look in Activity for a timeout or HTTP status. The app retries automatically. |
| App says **Blocked by Twitch** or **Awaiting Twitch progress** | Verify eligibility on [Twitch](https://www.twitch.tv/drops/campaigns). After progress appears in [Inventory](https://www.twitch.tv/drops/inventory), click **Refresh now**. |
| App says **Login needed** | The saved login is missing or expired. Stop the app and run the sign-in step again. If that doesn't help, delete `browser-profile` and repeat it. |
| Install or Chromium download fails | Check your connection, delete the `node_modules` folder if it exists, and run the start script again. |
| Dashboard doesn't open | Go to http://127.0.0.1:8411 yourself. |
| "Drops Farmer is already running" | A copy is already running, so use its dashboard. To restart, stop that copy with `Ctrl+C` in its window first. If no copy is running, another program is using port 8411; change the port (see [Settings](#settings)). |
| Error about the profile being in use | A browser window from an earlier run is still open. Close it and start again. |
| No games appear | Make sure you're signed in, then click **Refresh now** and wait a minute. If it's still empty, Twitch may have changed its pages. |
| Almost everything says **Game account not linked** | This is normal. Link only the games you play. |
| "Couldn't find" a game in **Activity** | You pressed Enter without picking a suggestion, and the name didn't match. Type part of the name and pick it from the list instead. |
| The search shows nothing for a game you know exists | Check the spelling. Results use Twitch's own search, so try the name as it appears on Twitch. |
| A game stays **Dormant** though an event has started | Click **Refresh now**. If it's still dormant, check the reason shown next to the game. |
| "Drop list loads once this game is selected" stays visible | Tick the game and click **Refresh now**. If it stays, the farmer still watches a drops-enabled stream for that game. |
| **Game account not linked** | Click **Link account**, connect the account, then click **Refresh now**. |
| **Video stalled**, or streams never play | Use a browser you already have, as shown below. |
| Minutes don't go up | Check at https://www.twitch.tv/drops/campaigns that the campaign counts for your account. The app moves to another channel after 25 minutes without progress. |
| Drops finish but aren't claimed | Check **Auto-claim** is on. Otherwise, claim them at https://www.twitch.tv/drops/inventory. |
| Chrome or Edge keeps coming to the front | Check `minimizeBrowser` isn't `false`, and that you started the latest version. |
| "Couldn't reach Twitch" warnings | The computer was asleep or the connection dropped. The app retries every 30 seconds and resumes by itself. |
| `Host ... not allowed` on Docker | Open the dashboard by IP address, or add that hostname to `ALLOWED_HOSTS`. |
| Unraid shows a question mark instead of the app icon | Click **Check for Updates** at the bottom of the Docker tab, then refresh the page. Unraid only re-reads a container's icon then. |
| Docker: blank or crashing browser | Make sure the container was started with `--shm-size=1g`. |

**Choose a browser.** Windows uses Edge by default, and macOS uses Chrome if it's installed. To use Google Chrome on Windows, run this in PowerShell from the project folder:

```powershell
$env:BROWSER_CHANNEL="chrome"; npm start
```

To force the bundled Chromium on macOS, run:

```bash
BROWSER_CHANNEL=chromium npm start
```

These commands don't open the dashboard, so go to http://127.0.0.1:8411 yourself. If you switch browsers, close the app first and delete `browser-profile`. You'll then need to log in again.

## Settings

`config.json` is created in the project folder when you first pick games (in the data folder on Docker). Stop the app before editing it.

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `8411` | Dashboard port. The `PORT` environment variable overrides it. |
| `autoClaim` | `true` | Claim finished drops automatically. |
| `inventoryRefreshMinutes` | `5` | How often to check progress and claim drops. |
| `campaignRefreshMinutes` | `30` | Routine interval for the Twitch fallback list. DropsAlerts has an independent five-minute schedule. |
| `playerReloadHours` | `4` | How often to reload the stream to free up memory. `0` turns it off. |
| `farmOrder` | `"ending"` | `"ending"` farms the campaign that ends soonest first; `"priority"` follows your game order. Also set from the dashboard's **Farm first** menu. |
| `minimizeBrowser` | `true` | Start the app's browser minimized. Set to `false` to keep it on screen. Docker always keeps it on screen. |
| `headless` | `false` | Hide the browser window. Log in once first; this mode hasn't been tested on live Twitch. |

## How it works

- **Signing in:** you log in yourself in a normal browser window, with no automation attached. The app doesn't try to hide that it's automated; it reuses the login saved in its profile.
- **Campaigns and progress.** The server fetches public listings from DropsAlerts. A background browser tab reads the Twitch inventory page for account-specific data. The full Twitch campaigns page is a fallback. The helper tab blocks video so it never counts as a second viewer.
- **Choosing a game:** among your selected games with something left to earn, it picks the one whose campaign ends soonest, or the top one in **My order** mode. Drops that can no longer be finished before they expire are ignored.
- **Choosing a stream:** for that game, it searches the game's directory using the "Drops enabled" filter. If a campaign only counts specific channels, it picks one of those.
- **Watching:** every 30 seconds it checks that the video is moving and the stream is still in the right category. A stuck player is reloaded once, and after that the channel is skipped for 15 minutes. After 25 minutes with no progress, the channel is skipped for an hour.
- **Staying out of the way:** the app's browser starts minimized and never pulls itself to the front. Flags in `src/twitch.js` stop Chrome from pausing a minimized stream.
- **Sleep:** time the computer spends asleep doesn't count against a channel, so a channel isn't wrongly skipped for "no progress" after a night's sleep.
- **Long runs:** every 4 hours it reloads the stream, because Twitch's player can use more memory the longer it runs. Drop progress isn't lost.
- **Claiming:** every 5 minutes it reloads your inventory and clicks any **Claim** buttons. A click requests a claim. Activity, History and Discord report success only after Twitch confirms it. The app also reads your claimed rewards so drops already earned aren't farmed again after a restart.
- **Dormant games:** selected games with nothing to earn are set aside and rechecked. See [Dormant mode](#dormant-mode).

Your Twitch login stays in `browser-profile/` on your machine. Treat that folder like a password, and don't share it. It's excluded from Git.

Twitch changes its site often, and the farmer relies on the structure of its pages, so a Twitch update can break campaign loading or claiming.

## Uninstall

1. Stop the app.
2. Delete the project folder. This also removes your saved login and settings.
3. Optional: delete the downloaded Chromium, which may be shared with other Playwright tools:
   - **Windows:** `%LOCALAPPDATA%\ms-playwright`
   - **macOS:** `~/Library/Caches/ms-playwright`
   - **Linux:** `~/.cache/ms-playwright`

On Docker, run the command below, then delete `/mnt/user/appdata/twitch-drops-farmer`, and `/mnt/user/appdata/twitch-drops-farmer-src` if you built the image yourself. If you set up one-click updates, also remove the Drops Farmer entry from the **Update apps** script.

```bash
docker rm -f twitch-drops-farmer && docker rmi ghcr.io/gvrxx/twitch-drops-farmer:latest
```

## Development

To publish a new version: change `version` in `package.json`, add a section for it at the top of `CHANGELOG.md`, commit, then tag and push it, for example `git tag v1.1.0` and `git push origin v1.1.0`. The Release workflow checks the tag matches `package.json`, runs the tests, publishes the Docker image and creates the GitHub release with that CHANGELOG section as its notes.

To publish a version again from newer code, for example after a fix to the workflow, move its tag and push it with `--force`. The Release workflow then rebuilds the image and updates the existing release's notes.

The repository is public, so keep personal details out of it. Commit with GitHub's noreply address (`git config user.email <id>+<username>@users.noreply.github.com`), because commit authors are public. Docker images are built without build attestations, because those record the GitHub push event, which includes the pusher's email address.

```bash
npm install
```

```bash
npm test
```

```bash
npm run smoke
```

`npm test` runs offline unit tests. After installing Playwright Chromium, run `node test/dashboard.js` to test the dashboard with simulated server events. `npm run smoke` uses a throwaway profile and checks that the app reaches the login step.

CI runs all three checks on macOS, Windows and Linux on every push. It also builds the Docker image and checks that the container reaches the login step and that the sign-in window opens and reopens.
