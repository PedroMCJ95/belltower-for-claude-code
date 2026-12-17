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
- Secrets have no `/config` row and a session reads them only when it starts. Set one with `/plugin configure belltower@belltower` (the topic can also be made by Connect phone) and restart the session. If Connect phone says it could not store the topic, this session still uses it from memory; run the command shown in the pane to keep it after a restart.
- A topic or token saved for another server is ignored (the pane says so): after changing the host press Connect phone for a new topic; if the saved topic or token really is for the new server, press the pane button that re-ties them to it. A secret cannot be cleared from inside the plugin: to remove every stored one run `claude plugin uninstall belltower@belltower`.
- Another open session made a new topic or changed the server: this session stops sending to ntfy until it is restarted.
- Telegram: send a message to the bot first, or it cannot message you. The chat id is a number (negative for groups).
- Corporate networks may block `ntfy.sh` or `api.telegram.org`.
- Failures are silent by design (no URL or token in any message); use `/belltower phone test` to see the reason class.
