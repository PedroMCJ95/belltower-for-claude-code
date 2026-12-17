# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- Connect phone (ntfy) failed with "error" when installed from a marketplace: the /config row key
  is not always `belltower.<field>`. The key is now found in `$.config.list()` (every read and write
  site), and a failure shows the real reason. If /config will not take the topic from the plugin, the
  pane keeps it in memory (masked until Reveal) and names the row to paste it into.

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
  showed. A host change clears the saved topic and token first; if that fails the server
  is left as it was. Other open sessions drop the topic and token they had cached.
- `off`, `install-app`, `uninstall-app` and all `phone` commands only run when the
  person types them (or presses the pane button), never on behalf of the model or
  another session.
- The sanitizer also masks `pass=`/`key=`/`auth=` style values, `--pass`/`--key`
  flags, `curl -u`, Azure account keys and `Authorization:` headers of any scheme.
- Creating a new topic (the remedy when a topic leaks) or changing a topic or token moves the
  shared epoch, so every other open session drops the secrets it cached and reloads them (and
  the settings) before its next send. First choice of a server keeps a topic or token entered at
  install time; only a change away from an earlier host clears them (`phone server none` too).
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
