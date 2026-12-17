# Troubleshooting details

## Permission state values
`belltower --check` prints one of: `authorized`, `provisional`, `denied`, `notDetermined` (or similar).
Anything but `authorized`/`provisional` means banners will not show.

## Reset a stuck permission
1. `./app/install.sh --uninstall` (also runs `tccutil reset AppleEvents` for the app).
2. Log out and in again, or restart, if the "Belltower" entry still lingers in System Settings > Notifications.
3. `./app/install.sh` again and answer the prompt (do not close the prompt window by killing the app).

## Files the app keeps
- `~/Applications/Belltower.app` the helper app
- `~/Library/Application Support/Belltower/mute-until` epoch ms written by the "Mute 1 hour" button
- `~/Library/Application Support/Belltower/sessions/<id>.json` per-session state (status, header word, terminal, tty, timestamp; no response text, no project name). Deleted when the session ends; files older than 24 hours are swept at session start; not written while the level is `off` or in non-interactive sessions
- `~/Library/Logs/Belltower.log` the app's log

## Helper app flags (for debugging by hand)
Run `~/Applications/Belltower.app/Contents/MacOS/belltower` (do not put the `~` inside quotes) with `--version`, `--check [--request]`,
`--sweep` (remove expired notifications) or `--clear-group <session id>`. Notifications are posted through
`open -g -n ~/Applications/Belltower.app --args --title T --text T --sound Glass --ttl 30 ...`.

## Phone push fails
- ntfy: a server must be chosen first (no default; the pane, or `/belltower phone server <https-url>` followed by **Confirm server** in the pane). The topic must be 1 to 64 letters, digits, `_` or `-`. A protected server needs `ntfyToken`.
- Secrets have no `/config` row and a session reads them only when it starts. Set one with `/plugin configure <name>@<marketplace>` (normally `belltower@belltower`; the bare name is rejected; the topic can also be made by Connect phone) and restart the session. If Connect phone says it could not store the topic, this session still uses it from memory; run the command shown in the pane to keep it after a restart.
- A topic or token saved for another server is ignored (the pane says so): after changing the host press Connect phone for a new topic; if the saved topic or token really is for the new server, press the pane button that re-ties them to it. A secret cannot be cleared from inside the plugin: to remove every stored one uninstall the plugin (`claude plugin uninstall belltower@belltower`), which should drop them (not tested: check with `claude plugin configure belltower@belltower --json`).
- Another open session made a new topic or changed the server: this session stops sending to ntfy until it is restarted, and the pane and `/belltower phone test` say "Topic changed in another session; restart Claude Code to use it here."
- Connect phone could not store the topic (reason shown in the pane): "could not run claude (it must be on the PATH)" means `claude` is not found through the PATH of the session; "not in the installed list" means the plugin was loaded from a folder (`--plugin-dir`) and has no id. Until the person pastes the new topic with `/plugin configure <name>@<marketplace>` (id from `claude plugin list`; shell form `claude plugin configure <name>@<marketplace> --values-stdin`), restarts and presses **Use the saved topic with <server>**, the topic stored before is ignored everywhere but in the session that made the new one.
- Telegram: send a message to the bot first, or it cannot message you. The chat id is a number (negative for groups).
- Corporate networks may block `ntfy.sh` or `api.telegram.org`.
- Failures are silent by design (no URL or token in any message); use `/belltower phone test` to see the reason class.

## No "Needs you" alert for a permission prompt
Another plugin's `classic.Notification` hook can run first and skip Belltower's (Claude Code prints `its classic.Notification hook was skipped`). Belltower backs it up with the session's own `session.state` event (waiting on a `permission prompt`): the alert comes about 1.5 s later with a generic text; whichever signal reports first alerts and the other stays quiet for that prompt (best effort: the backup only exists when the session reports `waiting` on a permission prompt, which it may not do while background agents run). If neither shows: Focus modes, level, mute, quiet hours, and the `question` event switch. A plugin that also bypasses the state event would silence both; nothing in Claude Code's API lets Belltower ask for a stronger position.
