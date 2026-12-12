import UIKit
import UserNotifications

/// Muster on iPhone: the page, kept in the app.
///
/// The page is the folder `web` in the app, which is `ios/bundle/web`: the
/// shared page without the parts only the website uses (see
/// scripts/ios-bundle.mjs). What it can ask of the app is here and in
/// Shell.swift: the share sheet, a tick on taps, the calendar sheet, the
/// Sunday reminder, the address New plans pushes go to, and a little longer
/// to finish sending. Nothing else.
@MainActor
enum App {
    static let config = ShellConfig(
        bridge: "musterApp",
        host: "muster",
        root: "/",
        start: "/",
        background: UIColor(named: "Page") ?? .systemBackground,
        // A group's address has no file behind it: the one page draws it.
        isAppPath: { $0.hasPrefix("/g/") || $0.hasPrefix("/j/") }
    )

    private static var unsent = false
    private static var holding = UIBackgroundTaskIdentifier.invalid

    static func launched() {
        retireThursday()
        StoreUpdate.watch()
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            // Straight away: the time iOS allows has to be asked for before this returns.
            MainActor.assumeIsolated { hold() }
        }
    }

    static func setUp(_ shell: Shell) {
        // Notifications may have been switched in Settings while the app was away.
        shell.onActive = { [weak shell] in shell?.run("window.musterAsk && musterAsk()") }
        shell.onMessage = { [weak shell] type, msg in
            switch type {
            case "calendar":
                // Apple's own new-event sheet, filled in. It needs no permission:
                // the person sees the entry and saves or cancels it themselves.
                guard let shell, shell.presentedViewController == nil,
                      let start = (msg["start"] as? NSNumber)?.doubleValue, let end = (msg["end"] as? NSNumber)?.doubleValue else { return true }
                CalendarSheet.shared.add(
                    title: msg["title"] as? String ?? "",
                    start: Date(timeIntervalSince1970: start / 1000),
                    end: Date(timeIntervalSince1970: end / 1000),
                    place: msg["place"] as? String ?? "",
                    notes: msg["notes"] as? String ?? "",
                    from: shell
                )
                return true
            case "unsent":
                unsent = msg["on"] as? Bool ?? false
                if !unsent { letGo() }
                return true
            case "pushToken":
                // New plans: this phone's address for pushes, which the page gives
                // each group. Only asked of iOS once notifications are allowed; the
                // answer comes back through the app delegate (registered below).
                // The page asks at every start while New plans is on, so a changed
                // address reaches it; with New plans off the phone never has one.
                Notices.allowed { allowed in if allowed { UIApplication.shared.registerForRemoteNotifications() } }
                return true
            case "review":
                // The page has seen real use: the App Store's own review sheet, if iOS shows it.
                if let shell { StoreReview.ask(from: shell) }
                return true
            case "pushOff":
                // New plans off: the phone lets go of its address. On again asks for a new one.
                UIApplication.shared.unregisterForRemoteNotifications()
                return true
            default:
                return false
            }
        }
    }

    /// Reminders set before 2.0 are the Thursday ones about a weekend. The first
    /// time 2.0 opens they are taken off unseen, so the old day never rings as
    /// well as the new one; the page then sets the Sunday ones, with the
    /// reminder still on and nothing asked again.
    private static func retireThursday() {
        let key = "remindersShape"
        guard UserDefaults.standard.integer(forKey: key) < 2 else { return }
        UNUserNotificationCenter.current().removeAllPendingNotificationRequests()
        UserDefaults.standard.set(2, forKey: key)
    }

    /// Changes still waiting to be sent: ask iOS for a little longer when the app goes out of sight.
    private static func hold() {
        guard unsent, holding == .invalid else { return }
        holding = UIApplication.shared.beginBackgroundTask { Task { @MainActor in letGo() } }
    }

    private static func letGo() {
        guard holding != .invalid else { return }
        UIApplication.shared.endBackgroundTask(holding)
        holding = .invalid
    }

    /// A group's link: https://muster.teloone.au/g/<id>, or muster://g/<id>.
    /// A join code's link: https://muster.teloone.au/j/<code>.
    static func opened(link: URL) {
        let path = link.scheme == "muster" ? "/" + (link.host ?? "") + link.path : link.path
        if path.hasPrefix("/j/") {
            let code = path.range(of: "^/j/[A-Za-z]{4}/?$", options: .regularExpression) != nil
            Shell.current?.show(code ? path : "/g/-")
            return
        }
        guard path.hasPrefix("/g/") else { return }
        // A link that's the wrong length opens the page that says so.
        let whole = path.range(of: "^/g/[A-Za-z0-9_-]{22}/?$", options: .regularExpression) != nil
        Shell.current?.show(whole ? path : "/g/-")
    }

    /// A tapped reminder opens the group it was about; a tapped New plans
    /// notification opens its plan in that group (the page shows the group
    /// if the plan isn't there), and the weekly reminder the evenings of the
    /// week it asked about.
    static func opened(notification: [AnyHashable: Any]) {
        guard let path = notification["open"] as? String,
              path.range(of: "^/g/[A-Za-z0-9_-]{22}$", options: .regularExpression) != nil else { return }
        if let plan = notification["plan"] as? String, plan.range(of: "^[A-Za-z0-9_-]{22}$", options: .regularExpression) != nil {
            Shell.current?.show(path + "?plan=" + plan)
        } else if let week = notification["week"] as? String, week.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", options: .regularExpression) != nil {
            Shell.current?.show(path + "?week=" + week)
        } else {
            Shell.current?.show(path)
        }
    }

    /// iOS gave this phone's address for pushes: to the page, as lower-case hex.
    static func registered(deviceToken: Data) {
        Notices.pushFailed = false
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Shell.current?.send(["type": "pushToken", "kind": "i", "token": token])
    }

    /// A New plans push arrived with the app open: it shows as a banner, and the
    /// open group is fetched now so the plan is there too.
    static func woke() {
        Shell.current?.send(["type": "wake"])
    }
}
