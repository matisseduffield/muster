// Muster's shell: the whole of the iPhone app that isn't the page, apart from
// App.swift (links, the calendar sheet, time to finish sending).
//
// It began as the file my apps share (APPS/app-store/shell/Shell.swift) and has
// been cut down to what Muster does. It shows the bundled page in a web view,
// opens the share sheet, gives a tick on taps, shows the Sunday reminder,
// opens links in Safari or Mail (and gives the page the address to copy when
// no mail app is set up), puts text on the pasteboard, opens a group (or a
// plan) from a link, a reminder or a New plans push, and keeps a copy of what
// the page has saved. A page can ask it for nothing else.
import UIKit
import WebKit
import UserNotifications

/// Where the bundled page lives and what it calls the app. App.swift fills one in.
struct ShellConfig {
    /// The object pages talk to: `window.<bridge>.postMessage(json)`.
    let bridge: String
    /// Where the bundled pages appear to live: app://<host><root>...
    let host: String
    let root: String
    /// The first page.
    let start: String
    let background: UIColor
    /// For single-page apps: addresses with no file behind them that still show the app.
    var isAppPath: (String) -> Bool = { _ in false }
}

/// Shows the app's own bundled page in a web view and gives it the few things
/// a page can't do alone: the share sheet, haptics, the Sunday reminder.
final class Shell: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {
    static let scheme = "app"
    static private(set) weak var current: Shell?

    let config: ShellConfig
    private(set) var web: WKWebView!
    /// The messages App.swift answers. Returns true when one is dealt with.
    var onMessage: (String, [String: Any]) -> Bool = { _, _ in false }
    /// The app is in front again.
    var onActive: () -> Void = {}

    private var first: String?
    private let tick = UISelectionFeedbackGenerator()
    private let tap = UIImpactFeedbackGenerator(style: .light)
    private let note = UINotificationFeedbackGenerator()

    init(config: ShellConfig) {
        self.config = config
        super.init(nibName: nil, bundle: nil)
        Shell.current = self
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func url(_ path: String) -> URL { URL(string: "\(Shell.scheme)://\(config.host)\(path)")! }

    /// Opens a page of the app, now or as the first page if nothing is up yet.
    func show(_ path: String) {
        if isViewLoaded { web.load(URLRequest(url: url(path))) } else { first = path }
    }

    // MARK: Screen

    /// The page is always dark, so the clock and battery are always light.
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = config.background

        let setup = WKWebViewConfiguration()
        setup.setURLSchemeHandler(Pages(config: config), forURLScheme: Shell.scheme)
        setup.dataDetectorTypes = []
        let content = setup.userContentController
        content.add(self, name: "shell")
        let bridge = """
        (() => {
          const out = window.webkit.messageHandlers.shell;
          window.\(config.bridge) = { postMessage: s => out.postMessage(String(s)), onmessage: null };
        })();
        """
        for source in [Shell.restoreScript(), bridge, Shell.feel] where !source.isEmpty {
            content.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }

        web = WKWebView(frame: view.bounds, configuration: setup)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = config.background
        web.scrollView.backgroundColor = config.background
        // The pages keep clear of the notch and home bar themselves.
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsBackForwardNavigationGestures = true
        web.allowsLinkPreview = false
        #if DEBUG
        web.isInspectable = true
        #endif
        view.addSubview(web)
        web.load(URLRequest(url: url(first ?? config.start)))

        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(resigned), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(active), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    /// What makes the pages sit like an app: no pinch or double-tap zoom, no
    /// long-press menus or text selection outside fields, and nothing showing
    /// through behind the clock when a page scrolls.
    private static let feel = #"""
    (() => {
      const style = document.createElement('style');
      style.textContent =
        '*{-webkit-touch-callout:none}' +
        'body{-webkit-user-select:none;user-select:none}' +
        'input,textarea,[contenteditable]{-webkit-user-select:text;user-select:text}' +
        'a,img{-webkit-user-drag:none}' +
        'body::before{content:"";position:fixed;top:0;left:0;right:0;height:env(safe-area-inset-top,0px);background:inherit;z-index:9;pointer-events:none}';
      document.documentElement.appendChild(style);
      const fix = () => {
        const meta = document.querySelector('meta[name="viewport"]');
        if (meta && !/user-scalable/.test(meta.content)) meta.content += ',maximum-scale=1,user-scalable=no';
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fix); else fix();
    })();
    """#

    @objc private func active() { onActive() }
    @objc private func resigned() { keepStorage() }

    // MARK: Messages

    /// To the page: arrives as `<bridge>.onmessage({ data: json })`.
    func send(_ message: [String: Any]) {
        guard isViewLoaded,
              let json = try? JSONSerialization.data(withJSONObject: message),
              let text = String(data: json, encoding: .utf8),
              let quoted = try? JSONSerialization.data(withJSONObject: text, options: .fragmentsAllowed),
              let literal = String(data: quoted, encoding: .utf8) else { return }
        run("(() => { const a = window.\(config.bridge); if (a && typeof a.onmessage === 'function') a.onmessage({ data: \(literal) }); })()")
    }

    /// Runs a line of script in the page.
    func run(_ script: String) {
        guard isViewLoaded else { return }
        web.evaluateJavaScript(script, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        // Only the app's own pages are ever the main frame: anything else opens in Safari.
        guard message.frameInfo.isMainFrame, web.url?.scheme == Shell.scheme,
              let text = message.body as? String, let data = text.data(using: .utf8),
              let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = msg["type"] as? String else { return }
        if onMessage(type, msg) { return }
        switch type {
        case "hello":
            // The page shows the version on its About page, sets the reminder's
            // switch by whether notifications are allowed, and says on the New
            // plans card when iOS has refused this phone an address for pushes.
            Notices.allowed { [weak self] allowed in
                self?.send([
                    "type": "info",
                    "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                    "notifications": allowed,
                    "push": Notices.push,
                    "pushFailed": Notices.pushFailed,
                ])
            }
        case "share":
            // The group's name goes as the subject where there is one (Mail), through
            // the public way of giving one.
            let item = ShareText(text: msg["text"] as? String ?? "", subject: msg["title"] as? String ?? "")
            let sheet = UIActivityViewController(activityItems: [item], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
            if presentedViewController == nil { present(sheet, animated: true) }
        case "haptic":
            // A light tap by default, a tick for a small change, and the phone's own "done" and "no".
            switch msg["kind"] as? String {
            case "tick": tick.selectionChanged()
            case "ok": note.notificationOccurred(.success)
            case "no": note.notificationOccurred(.error)
            default: tap.impactOccurred()
            }
        case "askNotifications":
            Notices.ask { [weak self] allowed in self?.send(["type": "notifications", "allowed": allowed]) }
        case "notify":
            Notices.replace(msg["items"] as? [[String: Any]] ?? [])
        case "openSettings":
            if let settings = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(settings) }
        case "copy":
            if let text = msg["text"] as? String, !text.isEmpty, text.count <= 200 { UIPasteboard.general.string = text }
        default:
            break
        }
    }

    // MARK: Leaving the app's pages

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        if url.scheme == Shell.scheme || url.scheme == "about" { return decisionHandler(.allow) }
        if let frame = navigationAction.targetFrame, !frame.isMainFrame { return decisionHandler(.allow) }
        leave(to: url)
        decisionHandler(.cancel)
    }

    /// Opens a link outside the app. With no mail app set up, an email link
    /// would do nothing, so the page is told and shows the address to copy.
    private func leave(to url: URL) {
        UIApplication.shared.open(url) { [weak self] opened in
            guard !opened, url.scheme == "mailto", let self else { return }
            self.send(["type": "noMail"])
        }
    }

    /// iOS ended the page's process to free memory: start the page again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView.url == nil { webView.load(URLRequest(url: url(config.start))) } else { webView.reload() }
    }

    // MARK: Keeping what the pages store

    // The page keeps its groups, your name and changes not yet sent in web
    // storage, which iOS may clear when the phone runs short of space. Each time
    // the app leaves the front, a copy of that storage goes in one file in the
    // app's own folder (Application Support/storage.json, which is in the phone's
    // backup). At launch, if the page's storage is found empty, the copy is put
    // back before the page runs. It is data only: the saved text is parsed as
    // JSON and set as storage values, never run. Nothing is sent anywhere.
    private static var storageFile: URL {
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent("storage.json")
    }

    private static func restoreScript() -> String {
        // Read as JSON, written out again, and handed to the page as one quoted
        // string for JSON.parse: whatever the file holds, it can only become values.
        guard let data = try? Data(contentsOf: storageFile),
              let saved = (try? JSONSerialization.jsonObject(with: data)) as? [String: String], !saved.isEmpty,
              let clean = try? JSONSerialization.data(withJSONObject: saved),
              let text = String(data: clean, encoding: .utf8),
              let quoted = try? JSONSerialization.data(withJSONObject: text, options: .fragmentsAllowed),
              let literal = String(data: quoted, encoding: .utf8) else { return "" }
        return "(() => { try { if (!localStorage.length) { const s = JSON.parse(\(literal)); for (const k in s) localStorage.setItem(k, s[k]); } } catch (e) {} })();"
    }

    func keepStorage() {
        guard isViewLoaded, web.url?.scheme == Shell.scheme else { return }
        web.evaluateJavaScript("JSON.stringify(localStorage)") { value, _ in
            guard let text = value as? String, text.hasPrefix("{"), text.count > 2, let data = text.data(using: .utf8) else { return }
            try? data.write(to: Shell.storageFile, options: .atomic)
        }
    }
}

/// What the share sheet is given: the text, and the group's name as the
/// subject for the ways of sharing that have one (an email).
final class ShareText: NSObject, UIActivityItemSource {
    private let text: String
    private let subject: String

    init(text: String, subject: String) {
        self.text = text
        self.subject = subject
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any { text }

    func activityViewController(_ activityViewController: UIActivityViewController, itemForActivityType activityType: UIActivity.ActivityType?) -> Any? { text }

    func activityViewController(_ activityViewController: UIActivityViewController, subjectForActivityType activityType: UIActivity.ActivityType?) -> String { subject }
}

/// Serves the bundled web folder to the web view.
final class Pages: NSObject, WKURLSchemeHandler {
    private let config: ShellConfig
    private let folder: URL
    // The kinds of file in the folder.
    private static let types = [
        "html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8",
        "png": "image/png", "woff2": "font/woff2", "txt": "text/plain; charset=utf-8",
    ]

    init(config: ShellConfig) {
        self.config = config
        folder = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true).standardizedFileURL
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let file = file(for: url.path), let data = try? Data(contentsOf: file) else {
            return task.didFailWithError(URLError(.fileDoesNotExist))
        }
        let type = Pages.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            return task.didFailWithError(URLError(.badServerResponse))
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private func file(for path: String) -> URL? {
        guard path.hasPrefix(config.root) else { return nil }
        var rest = String(path.dropFirst(config.root.count))
        if rest.isEmpty || rest.hasSuffix("/") { rest += "index.html" }
        let file = folder.appendingPathComponent(rest).standardizedFileURL
        var isFolder: ObjCBool = false
        if file.path.hasPrefix(folder.path + "/"), FileManager.default.fileExists(atPath: file.path, isDirectory: &isFolder), !isFolder.boolValue { return file }
        return config.isAppPath(path) ? folder.appendingPathComponent("index.html") : nil
    }
}

/// Notifications the phone shows by itself at a set time: the Sunday reminder
/// and the reminder on the day of a plan. No server involved. (What the server
/// pushes about plans only says here that the app takes them, and takes off or
/// moves the reminder of a plan that is off or has moved.)
enum Notices {
    /// iOS turned down this phone's request for a push address: the page's New
    /// plans card says it can't be turned on right now. Cleared when iOS gives one.
    static var pushFailed = false

    /// What the page is told about pushes: the app takes them, as an iPhone app.
    static let push = "i"

    static func allowed(_ done: @escaping (Bool) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let status = settings.authorizationStatus
            DispatchQueue.main.async { done(status == .authorized || status == .provisional) }
        }
    }

    static func ask(_ done: @escaping (Bool) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { allowed, _ in
            DispatchQueue.main.async { done(allowed) }
        }
    }

    /// Swaps everything waiting for these: [{ id, at (ms), title, body, open, plan?, week? }].
    /// One with a plan is that plan's reminder ("plan-<id>") and opens it; the weekly
    /// reminder carries its week (a Monday) and opens that week's evenings.
    /// iOS keeps at most 64 per app, so only the soonest go in.
    static func replace(_ items: [[String: Any]], limit: Int = 60) {
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        let now = Date().timeIntervalSince1970 * 1000
        let due = items
            .compactMap { item -> (at: Double, item: [String: Any])? in
                guard let at = (item["at"] as? NSNumber)?.doubleValue, at > now else { return nil }
                return (at, item)
            }
            .sorted { $0.at < $1.at }
            .prefix(limit)
        for (at, item) in due {
            let content = UNMutableNotificationContent()
            content.title = item["title"] as? String ?? ""
            content.body = item["body"] as? String ?? ""
            content.sound = .default
            if let open = item["open"] as? String {
                content.userInfo = ["open": open]
                if let plan = item["plan"] as? String { content.userInfo["plan"] = plan }
                if let week = item["week"] as? String { content.userInfo["week"] = week }
            }
            let when = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: Date(timeIntervalSince1970: at / 1000))
            let id = item["id"] as? String ?? String(Int(at))
            center.add(UNNotificationRequest(identifier: id, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)))
        }
    }

    /// A push says a plan is off (`gone`) or has moved (`plan`, `day`, `mins`)
    /// and the page may not be running: the plan's own reminder, if one is
    /// waiting, is taken off, or moved to the new day by the page's rule (9 in
    /// the morning, or two hours before a plan that starts before 11). The page
    /// writes it again in full the next time it runs.
    static func changed(_ info: [AnyHashable: Any], done: @escaping () -> Void) {
        let center = UNUserNotificationCenter.current()
        let isId = { (s: String) in s.range(of: "^[A-Za-z0-9_-]{22}$", options: .regularExpression) != nil }
        if let gone = info["gone"] as? String, isId(gone) {
            center.removePendingNotificationRequests(withIdentifiers: ["plan-" + gone])
            return done()
        }
        guard let plan = info["plan"] as? String, isId(plan),
              let day = info["day"] as? String,
              let mins = (info["mins"] as? NSNumber)?.intValue, (0...1439).contains(mins) else { return done() }
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return done() }
        let early = mins >= 660 ? 540 : max(0, mins - 120)
        let when = DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: early / 60, minute: early % 60, second: 0)
        let id = "plan-" + plan
        center.getPendingNotificationRequests { waiting in
            guard let old = waiting.first(where: { $0.identifier == id }) else { return done() }
            center.removePendingNotificationRequests(withIdentifiers: [id])
            guard let at = Calendar.current.date(from: when), at > Date(),
                  let content = old.content.mutableCopy() as? UNMutableNotificationContent else { return done() }
            let hour = (mins / 60 + 11) % 12 + 1, minute = mins % 60
            content.body = "Today at \(hour)\(minute == 0 ? "" : String(format: ":%02d", minute)) \(mins < 720 ? "am" : "pm")"
            center.add(UNNotificationRequest(identifier: id, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false))) { _ in done() }
        }
    }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        App.launched()
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let scene = UISceneConfiguration(name: "Default", sessionRole: connectingSceneSession.role)
        scene.delegateClass = SceneDelegate.self
        return scene
    }

    // New plans: the address for this phone's pushes, or none (then nothing is sent).
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        App.registered(deviceToken: deviceToken)
    }

    // No address: the page is told, and its New plans card says it can't be turned on right now.
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Notices.pushFailed = true
        Shell.current?.run("window.musterAsk && musterAsk()")
    }

    // A push about a plan that changed or was called off also wakes the app
    // (open or not, unless it was swiped away): the plan's reminder waiting on
    // this phone is moved or taken off, and the page, if it is up, fetches the group.
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
        Notices.changed(userInfo) {
            DispatchQueue.main.async {
                App.woke()
                completionHandler(.newData)
            }
        }
    }

    // A reminder that comes due while the app is open still shows, and so does a
    // pushed notification about a plan, which also has the page fetch the group now.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        if notification.request.trigger is UNPushNotificationTrigger {
            DispatchQueue.main.async { App.woke() }
        }
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        DispatchQueue.main.async { App.opened(notification: info) }
        completionHandler()
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let shell = Shell(config: App.config)
        App.setUp(shell)
        let window = UIWindow(windowScene: scene)
        window.backgroundColor = App.config.background
        window.rootViewController = shell
        window.makeKeyAndVisible()
        self.window = window
        let web = connectionOptions.userActivities.first { $0.activityType == NSUserActivityTypeBrowsingWeb }?.webpageURL
        if let link = web ?? connectionOptions.urlContexts.first?.url { App.opened(link: link) }
        #if DEBUG
        // For checks in the simulator: `simctl launch <device> <bundle> -link <url>`.
        let args = ProcessInfo.processInfo.arguments
        if let at = args.firstIndex(of: "-link"), at + 1 < args.count, let link = URL(string: args[at + 1]) { App.opened(link: link) }
        #endif
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if userActivity.activityType == NSUserActivityTypeBrowsingWeb, let link = userActivity.webpageURL { App.opened(link: link) }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        if let link = URLContexts.first?.url { App.opened(link: link) }
    }
}
