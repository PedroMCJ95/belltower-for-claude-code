// Belltower: tiny menu-less helper that posts one macOS notification and exits.
//
// Usage (flags in any order, all optional):
//   open -g -n "Belltower.app" --args --text T --title T --subtitle T --sound Glass \
//        --tty /dev/ttys003 --term apple|iterm|vscode|ghostty|warp|other --group <id> \
//        --ttl <minutes> --id <identifier>
//   "Belltower.app/Contents/MacOS/belltower" --sweep | --clear-group <group>
//   "Belltower.app/Contents/MacOS/belltower" --version | --check [--request]
//
// --ttl: the notification expires <minutes> after posting (0 = never). Every launch first removes
// expired delivered notifications of this app. --id: request identifier; posting again with the
// same id replaces the previous notification. --sweep / --clear-group only clean up and exit; they
// never show the permission prompt.
//
// Launched with no notification flags, it was started by macOS because the user clicked a
// notification or one of its actions: it handles the response and quits.
import AppKit
import UserNotifications

let fallbackVersion = "1.0.0"
let categoryId = "belltower"
let actionGo = "belltower.go"
let actionMute = "belltower.mute"
let muteDurationMs: Int64 = 3_600_000

// MARK: - Arguments

struct Options {
    var text: String?
    var title: String?
    var subtitle: String?
    var sound: String?
    var tty: String?
    var term: String?
    var group: String?
    var ttl: Int?
    var id: String?
    var sweep = false
    var clearGroup: String?
    var version = false
    var check = false
    var request = false

    var hasNotification: Bool { text != nil || title != nil || subtitle != nil }

    init(_ args: [String]) {
        var i = 0
        while i < args.count {
            let flag = args[i]
            let value: String? = (i + 1 < args.count) ? args[i + 1] : nil
            switch flag {
            case "--version": version = true
            case "--check": check = true
            case "--request": request = true
            case "--sweep": sweep = true
            case "--ttl": if let v = value, let n = Int(v) { ttl = min(max(n, 0), 1440) }; i += 1
            case "--id": id = value; i += 1
            case "--clear-group": clearGroup = value; i += 1
            case "--text": text = value; i += 1
            case "--title": title = value; i += 1
            case "--subtitle": subtitle = value; i += 1
            case "--sound": sound = value; i += 1
            case "--tty": tty = value; i += 1
            case "--term": term = value; i += 1
            case "--group": group = value; i += 1
            default: break  // unknown flags (and macOS-injected ones such as -psn_*) are ignored
            }
            i += 1
        }
    }
}

// MARK: - Logging (events only, never notification text)

let logURL = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Logs/Belltower.log")

func logEvent(_ event: String) {
    let fm = FileManager.default
    try? fm.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    if let size = (try? fm.attributesOfItem(atPath: logURL.path))?[.size] as? Int, size > 200_000 {
        try? fm.removeItem(at: logURL)
    }
    let line = "\(ISO8601DateFormatter().string(from: Date())) \(event)\n"
    guard let data = line.data(using: .utf8) else { return }
    if let h = try? FileHandle(forWritingTo: logURL) {
        h.seekToEndOfFile(); h.write(data); try? h.close()
    } else {
        try? data.write(to: logURL)
    }
}

// MARK: - Mute

func muteOneHour() {
    let dir = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Belltower")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let until = Int64(Date().timeIntervalSince1970 * 1000) + muteDurationMs
    try? String(until).write(to: dir.appendingPathComponent("mute-until"), atomically: true, encoding: .utf8)
    logEvent("muted 1h")
}

// MARK: - Expiry and cleanup

func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

func isExpired(_ info: [AnyHashable: Any]) -> Bool {
    guard let ttl = (info["ttl"] as? NSNumber)?.int64Value, ttl > 0,
          let posted = (info["postedAt"] as? NSNumber)?.int64Value else { return false }
    return posted + ttl * 60_000 < nowMs()
}

/// Removes delivered notifications selected by `pick`. Skips silently when the app has no
/// notification permission (nothing can be delivered then, and asking is not this function's job).
func removeDelivered(_ center: UNUserNotificationCenter, label: String,
                     where pick: @escaping (UNNotification) -> Bool, then done: @escaping () -> Void) {
    center.getNotificationSettings { settings in
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else {
            done(); return
        }
        center.getDeliveredNotifications { list in
            let ids = list.filter(pick).map { $0.request.identifier }
            if !ids.isEmpty {
                center.removeDeliveredNotifications(withIdentifiers: ids)
                logEvent("\(label) removed \(ids.count)")
            }
            done()
        }
    }
}

func sweepExpired(_ center: UNUserNotificationCenter, then done: @escaping () -> Void) {
    removeDelivered(center, label: "sweep", where: { isExpired($0.request.content.userInfo) }, then: done)
}

func clearGroup(_ center: UNUserNotificationCenter, group: String, then done: @escaping () -> Void) {
    removeDelivered(center, label: "clear-group", where: {
        let c = $0.request.content
        return c.threadIdentifier == group || (c.userInfo["group"] as? String) == group
    }, then: done)
}

// MARK: - Going to the terminal

let bundleIds: [String: String] = [
    "apple": "com.apple.Terminal",
    "iterm": "com.googlecode.iterm2",
    "vscode": "com.microsoft.VSCode",
    "ghostty": "com.mitchellh.ghostty",
    "warp": "dev.warp.Warp-Stable",
]

/// Only a plain tty device path may ever reach an AppleScript source string.
func validTTY(_ tty: String?) -> String? {
    guard let tty, tty.range(of: "^/dev/ttys[0-9]+\\z", options: .regularExpression) != nil else { return nil }
    return tty
}

func isRunning(_ bundleId: String) -> Bool {
    !NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty
}

func activateApp(_ bundleId: String) {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { return }
    NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
}

/// Runs an AppKit script; returns the string result or "error <n>".
func runScript(_ source: String) -> String {
    var err: NSDictionary?
    let result = NSAppleScript(source: source)?.executeAndReturnError(&err)
    if let err { return "error \(err[NSAppleScript.errorNumber] ?? "?")" }
    return result?.stringValue ?? "ok"
}

func terminalScript(tty: String) -> String {
    """
    tell application "Terminal"
      repeat with w in windows
        repeat with t in tabs of w
          if tty of t is "\(tty)" then
            set miniaturized of w to false
            set selected of t to true
            set index of w to 1
            activate
            return "tab"
          end if
        end repeat
      end repeat
      activate
      return "no tab"
    end tell
    """
}

func itermScript(tty: String) -> String {
    """
    tell application "iTerm2"
      repeat with w in windows
        repeat with t in tabs of w
          repeat with s in sessions of t
            if tty of s is "\(tty)" then
              tell w to select
              tell t to select
              tell s to select
              activate
              return "session"
            end if
          end repeat
        end repeat
      end repeat
      activate
      return "no session"
    end tell
    """
}

func goToTerminal(term: String?, tty: String?) -> String {
    let key = (term ?? "other").lowercased()
    let safeTTY = validTTY(tty)
    switch key {
    case "apple", "iterm":
        let id = bundleIds[key]!
        // Never launch an app that is not running just to look for a tab.
        guard let safeTTY, isRunning(id) else { activateApp(id); return "activated \(key)" }
        let source = key == "apple" ? terminalScript(tty: safeTTY) : itermScript(tty: safeTTY)
        return "\(key): \(runScript(source))"
    default:
        let id = bundleIds[key] ?? bundleIds["apple"]!
        activateApp(id)
        return "activated \(key)"
    }
}

// MARK: - App delegate

final class Delegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    let opts: Options
    init(_ opts: Options) { self.opts = opts }

    func applicationDidFinishLaunching(_ n: Notification) {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let go = UNNotificationAction(identifier: actionGo, title: "Go to terminal", options: [.foreground])
        let mute = UNNotificationAction(identifier: actionMute, title: "Mute 1 hour", options: [])
        center.setNotificationCategories([
            UNNotificationCategory(identifier: categoryId, actions: [go, mute], intentIdentifiers: [], options: [])
        ])

        if opts.check { runCheck(center); return }
        if opts.sweep || opts.clearGroup != nil {
            // Cleanup-only modes: fast, never prompt, hard cap in case a callback never fires.
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { exit(0) }
            sweepExpired(center) {
                guard let g = self.opts.clearGroup else { exit(0) }
                clearGroup(center, group: g) { exit(0) }
            }
            return
        }
        guard opts.hasNotification else {
            // Started by macOS to deliver a click: the response arrives right after launch.
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { exit(0) }
            sweepExpired(center) {}
            return
        }
        // Every launch sweeps first; the sweep never asks for permission, so posting can follow it.
        sweepExpired(center) { self.post(center) }
    }

    // The process must stay alive while the first-time permission prompt is on screen:
    // requestAuthorization only calls back after the human answers, and we never exit before that.
    func post(_ center: UNUserNotificationCenter) {
        center.requestAuthorization(options: [.alert, .sound]) { granted, error in
            guard granted else {
                let e = error as NSError?
                logEvent("auth denied (\(e?.domain ?? "-") \(e?.code ?? 0)); falling back to osascript")
                self.fallbackOsascript()
                exit(2)
            }
            let c = UNMutableNotificationContent()
            c.title = self.opts.title ?? "Claude"
            c.subtitle = self.opts.subtitle ?? ""
            c.body = self.opts.text ?? ""
            if let s = self.opts.sound, s.range(of: "^[A-Za-z0-9 _-]+\\z", options: .regularExpression) != nil {
                c.sound = UNNotificationSound(named: UNNotificationSoundName(s + ".aiff"))
            }
            c.categoryIdentifier = categoryId
            if let g = self.opts.group, !g.isEmpty { c.threadIdentifier = g }
            c.userInfo = ["tty": self.opts.tty ?? "", "term": self.opts.term ?? "",
                          "group": self.opts.group ?? "", "postedAt": nowMs(), "ttl": self.opts.ttl ?? 0]
            let identifier = (self.opts.id?.isEmpty == false) ? self.opts.id! : UUID().uuidString
            let request = UNNotificationRequest(identifier: identifier, content: c, trigger: nil)
            center.add(request) { e in
                logEvent(e == nil ? "delivered" : "delivery error \((e as NSError?)?.code ?? 0)")
                // Keep the 1 s grace that makes delivery reliable before quitting.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { exit(e == nil ? 0 : 3) }
            }
        }
    }

    /// Without permission the banner still goes out through osascript (text passed as arguments).
    func fallbackOsascript() {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = ["-e", "on run a", "-e",
                       "display notification (item 1 of a) with title (item 2 of a) subtitle (item 3 of a)",
                       "-e", "end run", "--", opts.text ?? "", opts.title ?? "Claude", opts.subtitle ?? ""]
        try? p.run(); p.waitUntilExit()
    }

    // MARK: --check

    func runCheck(_ center: UNUserNotificationCenter) {
        func finish() {
            center.getNotificationSettings { s in
                let name: String
                switch s.authorizationStatus {
                case .authorized: name = "authorized"
                case .denied: name = "denied"
                case .notDetermined: name = "notDetermined"
                case .provisional: name = "provisional"
                default: name = "unknown"
                }
                print(name); fflush(stdout)
                exit(name == "authorized" || name == "provisional" ? 0 : 1)
            }
        }
        center.getNotificationSettings { s in
            if self.opts.request && s.authorizationStatus == .notDetermined {
                // Stays alive until the human answers the system prompt.
                // The completion handler can fire early with UNErrorDomain 1 while the prompt is
                // still on screen, so on error keep polling the real status (up to 90 s) and only
                // then decide. Nothing is logged as a problem unless the final status is not granted.
                center.requestAuthorization(options: [.alert, .sound]) { _, e in
                    guard let err = e as NSError? else { finish(); return }
                    func settle(_ triesLeft: Int) {
                        center.getNotificationSettings { s2 in
                            let st = s2.authorizationStatus
                            if st == .authorized || st == .provisional {
                                finish()
                            } else if st == .notDetermined && triesLeft > 0 {
                                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { settle(triesLeft - 1) }
                            } else {
                                logEvent("request pending/denied (\(err.domain) \(err.code))")
                                finish()
                            }
                        }
                    }
                    settle(90)
                }
            } else {
                finish()
            }
        }
    }

    // MARK: Responses

    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                                withCompletionHandler h: @escaping (UNNotificationPresentationOptions) -> Void) {
        h([.banner, .list, .sound])
    }

    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                                withCompletionHandler h: @escaping () -> Void) {
        let info = r.notification.request.content.userInfo
        switch r.actionIdentifier {
        case actionMute:
            muteOneHour()
        case actionGo, UNNotificationDefaultActionIdentifier:
            let result = goToTerminal(term: info["term"] as? String, tty: info["tty"] as? String)
            logEvent("clicked: \(result)")
        default:
            break  // dismissed
        }
        h()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) }
    }
}

// MARK: - Entry point

let opts = Options(Array(CommandLine.arguments.dropFirst()))
if opts.version {
    let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? fallbackVersion
    print(v)
    exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = Delegate(opts)
app.delegate = delegate
app.run()
