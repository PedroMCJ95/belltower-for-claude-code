# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-17

First public release.

### Added
- Native macOS notifications for Claude Code sessions: needs-you (questions and
  permission prompts, with a reminder if you do not answer), finished turns,
  milestones (push, release, publish, deploy and similar), subagents finished,
  errors, and optional progress notes.
- Menu-less helper app ("Belltower") with a "Go to terminal" action that jumps
  to the right Terminal or iTerm2 tab, and a "Mute 1 hour" action.
- Auto-expiring notifications: configurable time to live (default 30 minutes),
  clear a session's notifications when you come back to it, and only the latest
  progress note per session is kept.
- `/belltower` command: level, mute and unmute, clear, ttl, test, phone server,
  phone test, language, settings.
- Quiet hours, per-event switches, per-event sounds, user-defined milestone patterns.
- Optional phone push through ntfy or Telegram. Off by default, with no server
  preselected: you choose public ntfy.sh, your own ntfy server, or your own
  Telegram bot. A "type only" privacy mode never sends project names or text.
- Sanitizer that masks secrets, URLs, emails, IP addresses and home paths before any
  text is shown or sent (best effort).
- English and Spanish interface.
- Session state files under `~/Library/Application Support/Belltower/sessions/`
  for future menu bar and widget companions.

### Security
- Hardening after the fourth audit: `/belltower test` sends the phone push only when the person
  typed it (a model or another plugin gets the local notification only); a "Needs you" banner is
  cleared as soon as the session goes on after you answer; progress notes are not posted at all
  without the helper app (nothing could replace or expire them); the sanitizer masks only the
  `name=value` pairs of a `Cookie:` header (no more false hits on prose), Digest authorization and
  `refresh_token x` / `--refresh-token x`; `clean()` caps its result and input whatever the caller asks;
  changing the server reports failure, and leaves it unchanged, when the setting cannot be saved.
  A topic or token entered at install time is only sent to a server the person picked explicitly.
- Changing the ntfy server is a two-step action: the command only stages the address
  (it expires after 10 minutes) and the settings pane applies exactly the address it
  showed. Stored secrets cannot be cleared, so each one is tied to the server it was made for
  (a non-secret host kept in the plugin store) and ignored for any other host, including after
  `phone server none`; if that cannot be recorded or the setting cannot be saved, the server is left
  as it was. Other open sessions drop the topic and token they loaded.
- A permission prompt is reported by `classic.Notification` and, as a backup, by the engine's own
  `session.state` ("waiting" on a "permission prompt"): another plugin's hook can continue past Belltower's
  with `next.to`, which Claude Code reports as "its classic.Notification hook was skipped". The backup alerts
  about 1.5 seconds later with a generic text. Whichever reports first alerts and the other stays quiet
  for that prompt (one alert, one reminder, one phone push); this is cleared only by the main conversation's
  next tool call, turn event or session end, so a sibling subagent's tool call or the state flipping
  busy and back does not repeat it. It is best effort: the backup only exists when the session reports
  "waiting" on a permission prompt. When a session dropped its topic because another session saved a new one, the pane and
  `/belltower phone test` now say "Topic changed in another session; restart Claude Code to use it here."
  (English and Spanish) instead of the generic "not configured" reason.
- `off`, `install-app`, `uninstall-app` and all `phone` commands only run when the
  person types them (or presses the pane button), never on behalf of the model or
  another session.
- The sanitizer also masks `pass=`/`key=`/`auth=` style values, `--pass`/`--key`
  flags, `curl -u`, Azure account keys and `Authorization:` headers of any scheme.
- Secrets (ntfy topic and token, Telegram bot token and chat id) are plugin options marked sensitive,
  which have no `/config` row. They reach a session only when it starts. Connect phone saves the new
  topic with `claude plugin configure <id> --values-stdin` (the value on stdin only, never in an argument),
  resolving the plugin's own id from `claude plugin list --json` (an exact `installPath` match that carries this plugin's own name first; a
  folder that only contains this plugin's counts only when it is the single candidate and carries this
  plugin's own name, so another plugin's id never receives the topic). `claude` is found through the
  session's PATH, which is documented. The session that saved it uses it at once, the others after a
  restart. If the CLI cannot be used (a `--plugin-dir` load, no `claude` on the PATH, a failure) the topic
  stays in memory for that session, masked until Reveal, and the pane says why (including "could not run
  claude (it must be on the PATH)") and names the field and the `/plugin configure <name>@<marketplace>`
  command with the plugin's full id (when the id is unknown: the form, `claude plugin list` as the place to
  find it, and the shell command `printf '{"ntfyTopic":"..."}' | claude plugin configure <name>@<marketplace> --values-stdin`; the bare name
  is rejected by the CLI). Secrets are described as kept by Claude Code's plugin option storage; a stored
  secret cannot be cleared by the plugin; uninstalling it drops them (seen on Claude Code 2.1.351; check with
  `claude plugin configure <id> --json`).
- When the new topic cannot be stored, the topic still stored (it may be the one that leaked) is marked
  revoked: no other session and no restart uses it until the person pastes the new one, restarts and presses
  "Use the saved topic with <server>". That button, and the one for the token, tie only what the pane shows as ignored,
  so a topic button never ties a token made for another server. Two quick presses of Connect phone run one
  flow. A session reads the shared epoch first thing at start, which narrows the window in which another
  session's new topic could be taken for its own.
- Creating a new topic (the remedy when a topic leaks) or changing the server moves the shared epoch, so
  every other open session drops the topic and token it loaded and sends nothing to ntfy until restarted.
  The first server chosen ties an install-time topic or token to itself; after a host change they stay
  ignored until Connect phone makes a new topic, or the person presses "Use the saved topic and token with <server>"
  in the pane (for a token made for the new server, or a topic pasted by hand).
- A mute is capped at 24 hours for everyone, and `ttl`, `set ...` and a mute longer than 2 hours
  only run when the person types them. The model-facing skill asks the user to type human-only
  commands instead of running them.
- Phone pushes do not follow redirects (a 3xx is a failure), so a server cannot bounce the
  topic or text to another host. Server addresses with a backslash, percent-escape, whitespace,
  user info or an invalid hostname are rejected, and the pane shows the host it will confirm.
- The sanitizer also masks `mysql -p <password>`, `sqlcmd -P`, `redis-cli -a`, `sshpass -p`,
  `openssl -k`, `docker login -p` (never `docker run -p` ports), `Cookie:`/`Set-Cookie:` values,
  names ending in `_base`, `_value`, `_hash`, `pw=`, `PGPASSWORD <value>` and URL passwords that contain `@`.
  Long identifiers (32 or more characters) stay hidden on purpose; this is documented in the README.
- Session state files are written to a temporary name and renamed, and removed again if the
  session ended while the write was in flight.
- Milestone detection looks at a bounded part of each command (no slowdown on
  very large commands). The phone push no longer holds back local notifications,
  and revealed topics and QR codes hide themselves after 30 seconds.
