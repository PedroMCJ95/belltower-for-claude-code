---
name: setting-up-belltower
description: Install, configure and troubleshoot the Belltower plugin (unofficial native macOS notifications and optional phone push for Claude Code). Use when the user says "set up notifications", "notifications not showing", "no banners", "connect my phone to Claude Code notifications", "configure /belltower", "mute notifications" or asks about Belltower.app.
---

# Setting up Belltower

Plugin: native macOS notifications for Claude Code (needs-you, finished, milestones, subagents,
errors), click-to-tab, auto-expiry, optional phone push (ntfy or Telegram). Helper app:
`~/Applications/Belltower.app`. Command: `/belltower`.

Hard rules: never print, echo or ask the user to paste a phone topic, token or chat id into the
chat. Secrets are plugin options with no `/config` row: the user sets them with `/plugin configure belltower@belltower`
(or the pane's Connect phone does it for the topic). Never read them back.
Do not run `app/install.sh` without telling the user it will show a macOS permission prompt.

## 1. Check the state

1. macOS only: `uname` must print `Darwin`; `swiftc --version` must work (else `xcode-select --install`).
2. App present: `test -d "$HOME/Applications/Belltower.app" && echo yes`.
3. Permission: `"$HOME/Applications/Belltower.app/Contents/MacOS/belltower" --check`
   prints the state (`authorized`, `denied`, `notDetermined`, ...). Only `authorized` or `provisional` works.
4. Plugin side: run `/belltower` for level, mute, quiet hours, phone, expiry and whether the app was found.

## 2. Install or uninstall the helper app

Easiest: ask the user to type `/belltower install-app` (builds from the plugin's own `app/install.sh`) or `/belltower uninstall-app` (or press the button in `/belltower settings`); these only run when the person types them. By hand: inside a clone, `./app/install.sh`; for an installed plugin,
`find ~/.claude -path '*belltower*' -name install.sh 2>/dev/null | head -3`.
If none is found, tell the user to clone `https://github.com/PedroMCJ95/belltower-for-claude-code` and run `./app/install.sh`.

- Install: `./app/install.sh` (builds, signs ad hoc, registers, asks permission once).
  `--build-only` builds without registering. `BELLTOWER_DEST=<dir>` changes the folder.
- Uninstall: `./app/install.sh --uninstall` (removes the app, its support folder and log).
- Without the app the plugin falls back to plain macOS notifications: no click-to-tab, no expiry, no actions.

After install, tell the user: System Settings > Notifications > Belltower > Allow, style **Alerts**.

## 3. Change settings

- Quick (you may run `all|important`, `unmute`, `clear`, `lang`, `test` and a mute up to 2 hours; for anything else below, ask the user to type it): `/belltower all|important|off`, `/belltower mute [30m|1h|2h|tomorrow]`, `/belltower unmute`,
  `/belltower clear`, `/belltower ttl <minutes>` (0 = never expire), `/belltower lang en|es`,
  `/belltower set minTurnSeconds|progressGapSeconds|permissionReminderMinutes <n>`, `/belltower set sound <event> <name|none>`.
- Everything else: `/belltower settings` opens the pane (level, event switches, mute, quiet-hour presets,
  expiry, language, hide project name, phone, helper app). Not in the pane: sounds and the three timings
  (`/belltower set ...`); custom quiet-hour times and milestone patterns have no control yet.
  <!-- PANE: update if the pane's sections or wording change -->
- Some commands only run when the person types them (or presses the pane button): `off`, `ttl`, `set ...`,
  `install-app`, `uninstall-app`, every `phone ...` command and a mute longer than 2 hours (a mute is capped at
  24 hours for everyone). Never try to run one yourself, not even to "verify": ask the user to type it and wait.
- Common asks: "too noisy" -> `/belltower important` and `/belltower ttl 10`; "hide project names" ->
  pane > privacy > hide project; "only when I am away" -> quiet hours or `/belltower mute`.

## 4. Diagnose "no notifications"

Work top to bottom, one check at a time, and say what you found.
1. `/belltower` shows `off`, a mute, or quiet hours? Fix with `/belltower all` / `/belltower unmute`.
2. `/belltower test`. Nothing at all: step 3. Arrives only after a delay or without buttons: step 4.
3. `belltower --check` not `authorized`: System Settings > Notifications > Belltower > Allow.
   Missing entry, or `UNErrorDomain error 1` ("not allowed for this application"): macOS remembered "no"
   (usually the prompt was killed). Enable it in settings; if stuck, reinstall to another folder with
   `BELLTOWER_DEST=<other dir> ./app/install.sh`, or change `CFBundleIdentifier` in `app/Info.plist`.
4. Banners hidden: a Focus mode (Do Not Disturb) is active; or the style is None. Choose Alerts so buttons
   always show. Check System Settings > Notifications > Belltower.
5. Click does not jump to the tab: System Settings > Privacy & Security > Automation > allow Belltower
   to control Terminal or iTerm2. Only Apple Terminal and iTerm2 jump to a tab; VS Code, Ghostty and Warp
   just activate the app.
6. Notifications linger: lower `/belltower ttl`, or check `cleanup.ttlMinutes` is not 0.

More cases: `references/troubleshooting.md`.

## 5. Connect a phone (safely)

Off by default; nothing leaves the Mac until the user opts in. Belltower has no server and the author receives
no data: the user brings their own channel. Never pick a server for the user. Explain the privacy trade-off
first: prefer `phone.content = type` (sends only "Claude Code - <event>").

- ntfy: the user installs the ntfy app and chooses a server, explicitly: public ntfy.sh (third-party service;
  the topic acts as a password) via the pane button, or their own server via `/belltower phone server <https-url>`, which only stages it: the user must press **Confirm server** in the pane (a topic and token saved for the old host are then ignored, since a stored secret cannot be cleared). Never try to confirm it on their behalf.
  Then the pane's Connect phone button creates a random topic and shows a QR code. The topic is a secret:
  anyone with it can read and spoof notifications. A protected server also needs the plugin option `ntfyToken`. The session that pressed Connect uses the new topic at once; other open sessions after a restart.
- Telegram: bot the user creates with `@BotFather` -> `telegramBotToken`; chat id -> `telegramChatId`.
- Enable phone push and pick the channel in the settings pane. Do not type or echo any of these values;
  point the user to `/plugin configure <name>@<marketplace>` (normally `belltower@belltower`; `claude plugin list` shows the full id and the bare name is rejected). They paste it in the masked field, then restart the session; let them enter it.
- Ask the user to type `/belltower phone test` to verify (it only runs when the person types it). If it fails, check the channel, that a server is chosen, and that the
  options are set, without printing them.

## What is stored locally

- Settings: the plugin's own store (shared by all sessions). Secrets: plugin options in Claude Code's option storage.
- `~/Library/Application Support/Belltower/mute-until` (mute time) and `~/Library/Logs/Belltower.log` (events only).
- `~/Library/Application Support/Belltower/sessions/<id>.json`: status, header word, terminal, tty and a timestamp per
  interactive session. No response text, no project name. Removed when the session ends; older than 24 hours are swept
  at session start; not written when the level is `off`.

## 6. Verify

Finish every setup by running `/belltower test` (Mac) and, if the phone is on, asking the user to type `/belltower phone test`. Ask the user to
confirm they saw the banner and, for the phone, the message. Click the banner once to trigger the Automation
prompt. Report what was verified and what was only assumed.
