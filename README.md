# Belltower

**Belltower — unofficial native notifications for Claude Code on macOS.**

Get native macOS notifications from your Claude Code sessions, so you can leave a long task
running and get pulled back only when it matters.

> Independent, unofficial community project. Not made, endorsed or supported by Anthropic or Apple.
> Free, "AS IS", no warranty. Runs on your Mac only; the author runs no server and receives no data.
> Phone push is off by default and you bring your own channel. Read the [Disclaimer](#disclaimer).


## What it does

- **Needs you**: questions, permission prompts, and a reminder if a permission prompt sits unanswered. A permission prompt is reported by two independent signals (Claude Code's `Notification` hook and the session's own "waiting on a permission prompt" state), so another plugin that swallows the hook cannot silence it. The two are matched so that one prompt normally gives one alert, but this is best effort: the backup only exists when the session reports "waiting" on a permission prompt (it may report busy while background agents run), and a rare mismatch can still give two alerts for one prompt.
- **Finished**: the turn is done (only if it took long enough to matter).
- **Milestones**: a push, PR, release, publish or deploy went through.
- **Subagents** finished, and **errors** that stopped the session.
- **Click to jump**: the notification takes you to the exact Terminal or iTerm2 tab of that session.
- **Self-cleaning**: notifications expire on their own, vanish when you return to the session,
  and (with the helper app installed) only the latest progress note per session is kept. Progress notes are
  only shown through the helper app: without it nothing replaces or expires them, so they are not posted at all.
  Notification Center stays clean.
- **Optional phone push** through ntfy or Telegram. Off by default, no server preselected: you bring your
  own channel. A privacy-first "type only" mode sends just "Claude Code - Finished", never a project name or any text.
- Quiet hours, mute, per-event switches and sounds. English and Spanish.

## Requirements

- macOS 13 or later
- Xcode command line tools (for `swiftc`): `xcode-select --install`
- Claude Code with plugin support

## Install

In a Claude Code terminal session:

```
/plugin install belltower --marketplace PedroMCJ95/belltower-for-claude-code
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```
claude plugin install belltower --marketplace PedroMCJ95/belltower-for-claude-code
```

In the desktop app (where `/plugin` does not run): click **+** next to the prompt box,
then **Plugins**, **Add marketplace** with `PedroMCJ95/belltower-for-claude-code`,
then **Add plugin**.

The plugin alone already sends basic notifications through macOS. For the full experience
(click-to-tab, expiry, actions) build the small helper app once:

```
git clone https://github.com/PedroMCJ95/belltower-for-claude-code.git
cd belltower-for-claude-code
./app/install.sh
```

The script builds `~/Applications/Belltower.app` from `app/main.swift`, signs it ad hoc,
registers it and asks macOS for notification permission. The installed plugin also contains
`app/install.sh` inside Claude Code's plugin folder, but its exact location depends on your Claude Code
version, so cloning is the reliable route. You can also ask Claude to "set up Belltower":
the bundled skill finds the script and walks you through it. You build the app yourself from the
source in this repository; no compiled app is distributed.

### Permissions, step by step

1. When the install script runs, macOS asks to allow notifications for **Belltower**. Click **Allow**.
2. Open **System Settings > Notifications > Belltower**. Turn on *Allow notifications* and choose the
   **Alerts** style, so banners stay until you act and the action buttons ("Go to terminal", "Mute 1 hour") always show.
3. The first time you click **Go to terminal**, macOS asks to let Belltower control Terminal or iTerm2
   (**Automation**). Allow it. You can review it later in **System Settings > Privacy & Security > Automation**.

## Commands

| Command | What it does |
| --- | --- |
| `/belltower` | Status: level, mute, quiet hours, phone, expiry, helper app found |
| `/belltower all` / `important` / `off` | `important` drops progress notes; `off` silences everything |
| `/belltower mute [30m\|1h\|2h\|tomorrow]` | Mute everything (default 1 hour, at most 24 hours); `tomorrow` = until 08:00 (never more than 24 hours ahead). A mute longer than 2 hours only runs when you type it |
| `/belltower unmute` | End a mute |
| `/belltower clear` | Remove this session's notifications now |
| `/belltower ttl <minutes>` | Time before notifications expire, 0 to 1440 (0 = never). Only runs when you type it |
| `/belltower test` | Send a test notification |
| `/belltower phone server <https-url>` | Stages your own ntfy server (https only). It is not used until you press **Confirm server** in the settings pane (the staged address expires after 10 minutes, and Confirm applies exactly the address the pane shows); `none` clears it (and the saved topic and token); no argument shows the current one |
| `/belltower phone test` | Send a test to your phone (type-only text) |
| `/belltower lang en\|es` | Interface language |
| `/belltower set minTurnSeconds\|progressGapSeconds\|permissionReminderMinutes <n>` | Advanced timings (see the settings reference). Only runs when you type it |
| `/belltower set sound <event> <name\|none>` | macOS sound for an event (`progress`, `milestone`, `question`, `done`, `error`, `subagent`) |
| `/belltower settings` | Open the settings pane |
| `/belltower install-app` / `uninstall-app` | Build and install the helper app from the plugin's `app/install.sh`, or remove it and its data |

`off`, `ttl`, `set ...`, `install-app`, `uninstall-app`, every `phone ...` command and a mute longer than 2 hours only run when you type them yourself (or press the matching pane button): a command that comes from the model, another session or another plugin is refused. Level changes to `all` or `important`, `unmute`, `clear`, `test` and `lang` are not gated. They cannot add or change a destination, but `all`, `important` and `unmute` can undo your own `off` or mute, which brings back the notifications (and the phone pushes) you had already set up. `test` is local only when it does not come from you; when you type it (or press the pane button) it also sends a test push to your phone if phone push is on and the "Needs you" event is selected. Any mute is capped at 24 hours.

The helper app's **Mute 1 hour** button on a notification does the same as `/belltower mute 1h`, for every session.

### Settings pane

`/belltower settings` opens a pane beside the chat with: level, per-event switches, mute, quiet hours
(three presets), expiry, language, hide project name, install or remove the helper app, and the phone
connection (channel, content, server choice and confirmation, a QR code to subscribe from the ntfy app) plus test buttons.
Secrets (topic, tokens) are shown masked, only the last 4 characters. **Reveal** shows the topic and the QR code for 30 seconds and then hides them again.

Not in the pane: sounds and the three timings are changed with `/belltower set ...`; custom quiet-hour
times, `milestones` and `extraMilestones` have no control yet (the defaults apply). Tokens and Telegram
values are plugin options you set with `/plugin configure belltower@belltower` (they have no `/config` row). The id is `<name>@<marketplace>`; `claude plugin list` shows yours, and the bare name `belltower` is rejected.

## Settings reference

Stored by the plugin (cross-session). Values outside the allowed range fall back to the default. See above for which ones the pane or a command can change.

| Key | Default | Meaning |
| --- | --- | --- |
| `language` | `en` | `en` or `es` |
| `level` | `all` | `all`, `important` (no progress notes) or `off` |
| `events.progress` `.milestone` `.question` `.done` `.error` `.subagent` `.permissionReminder` | all `true` | Per-event switch |
| `minTurnSeconds` | `8` | A finished turn notifies only if it took at least this long |
| `progressGapSeconds` | `20` | Minimum time between progress notes |
| `permissionReminderMinutes` | `3` | Remind once if a permission prompt is still unanswered (1 to 120) |
| `quietHours` | off, `22:00` to `08:00` | Local time, may wrap midnight. Only questions and errors, silently |
| `muteUntil` | `0` | Epoch ms; also honours the app's mute file |
| `sounds` | question `Glass`, done `Pop`, error `Basso`, others none | macOS sound name per event |
| `milestones` | generic list | Regex sources: `git push`, `gh pr create\|merge`, `gh release create`, `npm\|pnpm\|yarn publish`, `cargo publish`, `docker push`, `vercel\|netlify\|fly deploy`, `kubectl apply`, `terraform apply`, `rsync\|scp` to a host. Dry runs and `--help` are skipped; only the first 4000 characters of a command are examined, so a push after a very long heredoc may not be noticed |
| `extraMilestones` | `[]` | Your own regexes; invalid ones are ignored |
| `privacy.hideProject` | `false` | Title is just "Claude Code" instead of "<project> · Claude Code" |
| `cleanup.ttlMinutes` | `30` | Expiry in minutes, `0` = never (0 to 1440) |
| `cleanup.clearOnReturn` | `true` | Clear a session's notifications when you send it a prompt |
| `cleanup.replaceProgress` | `true` | Each new progress note replaces the previous one |
| `phone.enabled` | `false` | Master switch for phone push |
| `phone.channel` | `ntfy` | `ntfy` or `telegram` |
| `phone.server` | empty (none) | ntfy server, https only. Empty until you choose: public ntfy.sh (a third-party service) or your own. Phone push to ntfy cannot send while it is empty |
| `phone.content` | `type` | `type` = only "Claude Code - <event>"; `summary` = project and cleaned text |
| `phone.events` | question, done, error | Which events go to the phone |

Secrets are plugin options, kept by Claude Code's plugin option storage (the plugin does not choose where), not in
the settings above: `ntfyTopic`, `ntfyToken` (optional), `telegramBotToken`, `telegramChatId`. Because they are
sensitive they have no `/config` row: a session reads them once, when it starts. Connect phone looks up the plugin's
full id with `claude plugin list --json` and writes the topic with `claude plugin configure <id> --values-stdin`
(the value goes on stdin, never in a command line). Both run the `claude` command found on your `PATH`, like any other
tool you run: a `claude` earlier on the PATH than the real one would receive the new topic, so keep your PATH as you
expect it. The session that saved the topic uses it at once and the other open sessions after a restart.
If the commands cannot run, the topic is kept in memory for the session and the pane says why (for example "could not
run claude (it must be on the PATH)") and which command to run: `/plugin configure <id>` with the plugin's full id, or,
when the id cannot be found, the form `/plugin configure <name>@<marketplace>` (the id is listed by `claude plugin list`;
from a shell, with the JSON on stdin: `printf '{"ntfyTopic":"..."}' | claude plugin configure <name>@<marketplace> --values-stdin`). The topic that was stored before may be the one
that leaked, so it is then ignored by every other session and after a restart until you paste the new topic, restart and press
**Use the saved topic with <server>** in the pane. A stored secret cannot be cleared by the plugin: uninstalling the plugin
(`claude plugin uninstall belltower@belltower`) drops them (seen on Claude Code 2.1.351: after reinstalling, the options show as not set); check afterwards with
`claude plugin configure belltower@belltower --json`.

## Phone setup

Nothing leaves your Mac unless you enable the phone and configure a channel. Belltower has no server of its own:
you bring your own channel, and the author receives no data.

**ntfy** (simplest)
1. Install the ntfy app (iOS or Android).
2. Choose a server, in the settings pane (**Connect phone**) or by command. There are two explicit choices:
   - **Use public ntfy.sh**: a third-party service run by someone else, where the topic acts as a password.
   - **Use my own ntfy server**: run `/belltower phone server https://your-server.example` (https only), then press **Confirm server** in the pane. The command only stages the address, so nothing (and no one asking from the chat) can redirect your topic and token silently. Each saved topic and token is tied to the server it was made for and is ignored for any other host (a stored secret cannot be erased); other open sessions stop using theirs until restarted. After a change you press **Connect phone** again for a new topic. If the saved topic or token really is for the new server (for example a token for your own protected server), press **Use the saved topic and token with <host>** in the pane.
3. Press **Connect phone**: a random topic is generated and saved in the plugin options, and the pane shows a QR code
   to subscribe. The topic is a secret: anyone who knows it can read your notifications and send you fake ones.
   Treat it like a password and never paste it into a chat.
4. Enable phone push, then run `/belltower phone test`.
5. If your server is protected, add an access token in the plugin option `ntfyToken` with `/plugin configure belltower@belltower` (then restart). A topic or token entered before any server was chosen is only ever sent to the first server you pick yourself (ntfy.sh button or **Confirm server**): with no server chosen nothing is sent. If you meant a different server for that token, do not pick public ntfy.sh; after changing to another host the saved topic and token are ignored.

**Telegram**
1. In Telegram, talk to `@BotFather`, run `/newbot`, copy the bot token. The bot is yours.
2. Send any message to your new bot, then get your chat id (for example from `@userinfobot`, or the `getUpdates` method of the Bot API).
3. Set `telegramBotToken` and `telegramChatId` with `/plugin configure belltower@belltower`, then restart the session. Enable phone push, channel `telegram`, run `/belltower phone test`.

Prefer `phone.content: type` (the default): the message is only "Claude Code - Needs you", with no project or text.

## Privacy

- The project has no server, no account, no telemetry and no analytics. The author receives no data.
- By default nothing leaves your Mac. The only network calls happen if you enable phone push and choose a
  channel, and only for the events you select.
- You bring your own channel. ntfy: your own server or ntfy.sh (run by ntfy LLC; see its privacy policy).
  Telegram: a bot you create yourself with @BotFather (see Telegram's Bot Developer Terms). Pushes to an iPhone
  go through Apple and Google push infrastructure when you use ntfy.sh. Messages are not end-to-end encrypted by this project.
- A ntfy topic works like a password: anyone who knows it can read your notifications and send you fake ones.
  The plugin generates a random one for you. Do not share it or paste it into a chat.
- Default content is "type only" (for example "Finished"), with no project name and no text. Choosing
  "summary" sends project names and cleaned text to the service you picked.
- Best-effort cleaning: before text is shown or sent it is cleaned (code blocks removed, URLs reduced to the host,
  emails, IPv4 addresses, common token formats such as provider keys, GitHub, GitLab, Stripe and Hugging Face tokens, JWTs, `Bearer` and `Basic` values,
  private key blocks, `NAME=value` or JSON values whose name contains password, passwd, pwd, token, secret, api key, access/private/auth/signing/client key or ends in `_key`, plus a plain `pass=`, `passphrase=`, `key=` or `auth=` (also with a prefix, such as `DB_PASS=` or `AccountKey=`),
  secret flags such as `--token`, `--password`, `--pass`, `--key`, `--secret-key` and `--auth`, `mysql -p`, `sqlcmd -P`, `redis-cli -a`, `sshpass -p`, `docker login -p`, `curl -u user:password`, `Authorization:` (including Digest) and `Cookie:`/`Set-Cookie:` headers (the `name=value` pairs only), `refresh_token` values,
  credentials inside URLs of any scheme, and long random strings masked, home paths shortened to `~/`).
  This is a best effort and does not guarantee that nothing sensitive is ever shown or sent.
- Long identifiers are hidden on purpose: any unbroken run of 32 or more letters, digits, `_` or `-` (a commit hash, a UUID, a long function or file name) and any run of 24 or more that contains a digit is shown as `•••`. The cleaner cannot tell a harmless id from a secret, so it errs on the side of hiding; expect some banners such as "Committed ••• on main".
- Secrets live in Claude Code's plugin option storage; the code is written not to log them or put them in error
  text, and tests check that, but that is not a guarantee.
- The helper app posts notifications and, on click, focuses a terminal tab. It writes the mute time to
  `~/Library/Application Support/Belltower/mute-until` and a log (events only, never message text) to
  `~/Library/Logs/Belltower.log`.
- The plugin writes one small state file per interactive session to
  `~/Library/Application Support/Belltower/sessions/<id>.json` while the level is not `off`: status
  (working, waiting, idle), a header word, terminal kind, tty device and a timestamp. It never contains
  response text or the project name. It is deleted when the session ends, and files older than 24 hours are
  deleted when a session starts. `app/install.sh --uninstall` deletes the whole folder and the log.
- `plugin.json` lists `ntfy.sh` and `api.telegram.org` under `network.hosts` for transparency only: Claude Code
  treats that list as the author's declaration, not a limit, so a custom ntfy server you confirm works without adding it.

## Terminal support

| Terminal | Click action |
| --- | --- |
| Apple Terminal | Jumps to the session's tab |
| iTerm2 | Jumps to the session's tab |
| VS Code terminal | Activates the app (cannot pick the tab) |
| Ghostty, Warp | Activates the app (untested) |

## Troubleshooting

- **`UNErrorDomain error 1` / "Notifications are not allowed"**: macOS remembered "no", typically because the
  permission prompt was killed. Enable it in System Settings > Notifications > Belltower. If the entry is
  missing or stuck, install to another folder (`BELLTOWER_DEST=~/Applications/alt ./app/install.sh`) or
  change `CFBundleIdentifier` in `app/Info.plist`, then run the script again.
- **No banners**: check Focus modes (Do Not Disturb hides them), that the style is Alerts or Banners, that
  `/belltower` does not show `muted` or `off`, and quiet hours.
- **Click does not switch tab**: allow Belltower under Privacy & Security > Automation.
- **Check the app**: `~/Applications/Belltower.app/Contents/MacOS/belltower --check` prints the permission state.
- **Phone test says not configured**: enable phone push, choose a server (`/belltower phone server`), and set the topic or the Telegram bot. A topic or token saved for another server is ignored (the pane says so): press **Connect phone** again. A secret set while a session was open reaches it only after a restart. If the pane or `/belltower phone test` says "Topic changed in another session; restart Claude Code to use it here.", another session saved a new topic: restart this one.
- **A permission prompt gave no "Needs you" alert**: another plugin's hook can run before Belltower's `Notification` hook and skip it (Claude Code then prints "its classic.Notification hook was skipped"). Belltower also listens to the session's own "waiting on a permission prompt" state, which alerts about 1.5 seconds later with a generic text (not the prompt's own); if even that does not show, check Focus modes, the level, mute and the `question` event switch. The one case not covered is a plugin that also bypasses that state event, which is not known to exist.
- **Remove every stored secret**: they cannot be cleared from inside the plugin; uninstalling it with `claude plugin uninstall belltower@belltower` removes them (seen on Claude Code 2.1.351; check with `claude plugin configure belltower@belltower --json`), then install it again if you want it back.
- **"could not run claude (it must be on the PATH)"**: the plugin runs `claude` through your `PATH` to save the topic. Start Claude Code from a shell where `claude` resolves, or set the topic by hand as the pane explains.
- **Uninstall**: `./app/install.sh --uninstall` removes the app and its data. Then remove the plugin with `/plugin`.

## Roadmap

Ideas, no commitment: a menu bar app, a widget, and a companion for other devices.

## Disclaimer

This is an independent, unofficial community project. It is not made, endorsed or supported
by Anthropic or Apple. "Claude" and "Claude Code" are trademarks of Anthropic, PBC. "Apple",
"Mac", "macOS", "iPhone" and "Apple Watch" are trademarks of Apple Inc., registered in the
U.S. and other countries and regions. "Telegram" and "ntfy" belong to their respective owners.
They are used only to say what this software works with.

The software is provided free of charge, "AS IS", without warranties of any kind (see sections
7 and 8 of the Apache License 2.0). It runs entirely on your own Mac. The author does not
operate any server, does not receive, store or have access to any data from your use of it,
and has no control over the services you connect it to.

Phone push is off by default. If you turn it on, YOU choose the channel (your own ntfy server,
ntfy.sh, or your own Telegram bot), what is sent, and to whom. You are responsible for that
choice and for how you configure it (keeping the topic or token secret, using a private
server if your content is sensitive), for the terms and privacy policies of the services you
use, and for any confidentiality or data protection duties you have towards your employer,
clients or other people. Text cleaning (masking of secrets) is best-effort and does not
guarantee that nothing sensitive is ever displayed or sent.

To the maximum extent permitted by applicable law, the author is not liable for any damage,
loss or claim arising from your use of this software or from services you connect to it.
Nothing in this notice excludes or limits liability that cannot be excluded or limited by
law, including liability for intent or gross negligence, or liability that mandatory consumer
protection or product liability rules impose on a person acting in the course of a
commercial activity.

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability privately.

## Support

Belltower is free and always will be. If you want to chip in, use [GitHub Sponsors](https://github.com/sponsors/PedroMCJ95): any amount, no tiers. A donation is a gift: it buys no support, features or priority.

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE) (including trademarks) and [CHANGELOG](CHANGELOG.md).
