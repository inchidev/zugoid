import UIKit
import WebKit
import SafariServices
import UserNotifications
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let window = UIWindow(windowScene: windowScene)
        let controller = ZugoidBridgeViewController()
        window.rootViewController = controller
        controller.installLaunchCover(in: window)
        self.window = window
        window.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    // A file just shared opens the app's own marking page. At launch the Server list asks for it
    // instead, so it can't race the list reopening the last Server.
    func sceneDidBecomeActive(_ scene: UIScene) {
        guard ZugoidSharePlugin.listIsUp, let controller = window?.rootViewController as? ZugoidBridgeViewController else { return }
        if controller.openPendingShare() { return }
        if let editor = ZugoidShareStore.takePendingEditor() {
            controller.openServer(url: editor)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// Manages a live LRU pool of Server WKWebViews beside Capacitor's bundled Server list,
/// plus a bottom-sheet Server switcher in its own isolated WebView. Switching between
/// Servers is instant (no cold reload) and no Server page ever sees the device Server list.
class ZugoidBridgeViewController: CAPBridgeViewController, WKNavigationDelegate {
    private let maxLiveServers = 3
    private var serverViews: [String: WKWebView] = [:]
    private var serverObservations: [String: NSKeyValueObservation] = [:]
    private var serverOrder: [String] = []
    private var activeOrigin: String?
    private var keyboardTop: CGFloat?

    private var switcherView: WKWebView?
    private var switcherOpen = false
    private var bridgeScriptSource: String?
    private var launchCover: UIView?
    private weak var launchingServer: WKWebView?
    private var initialRouteResolved = false

    func installLaunchCover(in window: UIWindow) {
        // Attach to the window so the cover stays visible when the list WebView is hidden.
        guard let cover = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()?.view else { return }
        cover.frame = window.bounds
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.accessibilityViewIsModal = true
        window.addSubview(cover)
        launchCover = cover
    }

    func initialRouteDidResolve() {
        initialRouteResolved = true
        dismissLaunchCoverIfReady()
    }

    private func dismissLaunchCoverIfReady() {
        guard initialRouteResolved, launchingServer == nil else { return }
        launchCover?.removeFromSuperview()
        launchCover = nil
    }

    private func finishLaunchingServer(_ webView: WKWebView) {
        guard webView === launchingServer else { return }
        webView.navigationDelegate = nil
        launchingServer = nil
        dismissLaunchCoverIfReady()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finishLaunchingServer(webView)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showListAfterLaunchFailure(webView)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showListAfterLaunchFailure(webView)
    }

    private func showListAfterLaunchFailure(_ webView: WKWebView) {
        guard webView === launchingServer else { return }
        if let origin = activeOrigin, serverViews[origin] === webView {
            evictServer(origin: origin)
            showServers()
        } else {
            finishLaunchingServer(webView)
        }
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(ZugoidSharePlugin())
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(keyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        if let url = Bundle.main.url(forResource: "native-bridge", withExtension: "js", subdirectory: "public"),
           let source = try? String(contentsOf: url, encoding: .utf8) {
            bridgeScriptSource = source
            webView?.configuration.userContentController.addUserScript(
                WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }
    }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        // Keep the active Server alive and evict hidden background WebViews under memory pressure.
        let hidden = serverOrder.filter { $0 != activeOrigin }
        for origin in hidden {
            evictServer(origin: origin)
        }
    }

    /// Fits the active WebView above the keyboard in step with its animation, so a Client's header and focused input stay on screen.
    @objc private func keyboardWillChangeFrame(_ notification: Notification) {
        guard let container = webView?.superview,
              let end = (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        keyboardTop = container.convert(end, from: nil).minY
        let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let curve = notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
        UIView.animate(withDuration: duration, delay: 0, options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState]) {
            self.layoutPages()
            container.layoutIfNeeded()
        }
    }

    private func installSwitcher() {
        guard switcherView == nil, let listView = webView, let container = listView.superview,
              let start = bridge?.config.appStartServerURL, let scheme = start.scheme else { return }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = listView.configuration.websiteDataStore
        configuration.setURLSchemeHandler(listView.configuration.urlSchemeHandler(forURLScheme: scheme), forURLScheme: scheme)
        configuration.userContentController.add(ZugoidRailMessages(controller: self), name: "zugoidRail")
        let sheet = WKWebView(frame: .zero, configuration: configuration)
        sheet.isOpaque = false
        sheet.backgroundColor = .clear
        sheet.scrollView.backgroundColor = .clear
        sheet.scrollView.isScrollEnabled = false
        sheet.scrollView.contentInsetAdjustmentBehavior = .never
        sheet.isHidden = true
        container.addSubview(sheet)
        var components = URLComponents(url: start.appendingPathComponent("rail.html"), resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "mode", value: "sheet")]
        if let url = components?.url {
            sheet.load(URLRequest(url: url))
        }
        switcherView = sheet
    }

    private func normalizeOrigin(_ raw: String) -> String? {
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(), let host = url.host else { return nil }
        let local = host == "localhost" || host == "127.0.0.1" || host == "::1"
        guard scheme == "https" || (scheme == "http" && local) else { return nil }
        return "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "")
    }

    private func makeServerWebView(origin: String, initialUrl: URL) -> WKWebView? {
        guard let listView = webView, let container = listView.superview else { return nil }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = listView.configuration.websiteDataStore
        configuration.allowsInlineMediaPlayback = true
        if let source = bridgeScriptSource {
            configuration.userContentController.addUserScript(
                WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }
        configuration.userContentController.addScriptMessageHandler(
            ZugoidHostMessages(controller: self, expectedOrigin: origin),
            contentWorld: .page,
            name: "zugoidHost"
        )
        let view = WKWebView(frame: container.bounds, configuration: configuration)
        view.isOpaque = true
        view.backgroundColor = .black
        view.scrollView.backgroundColor = .black
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsBackForwardNavigationGestures = false
        // WebKit scrolls the page up to show a focused input before the Client has laid out at its new height.
        let observation = view.scrollView.observe(\.contentOffset) { [weak view] scrollView, _ in
            guard scrollView.contentOffset != .zero, view?.url?.scheme?.hasPrefix("http") == true else { return }
            scrollView.contentOffset = .zero
        }
        serverObservations[origin] = observation
        if let sheet = switcherView {
            container.insertSubview(view, belowSubview: sheet)
        } else {
            container.addSubview(view)
        }
        if let cover = launchCover {
            launchingServer = view
            view.navigationDelegate = self
            cover.superview?.bringSubviewToFront(cover)
        }
        view.load(URLRequest(url: initialUrl))
        return view
    }

    func openServer(origin rawOrigin: String) {
        guard let origin = normalizeOrigin(rawOrigin), let url = URL(string: origin + "/") else { return }
        openServer(origin: origin, targetUrl: url, navigateIfLoaded: false)
    }

    func openServer(url: URL) {
        guard let origin = normalizeOrigin(url.absoluteString) else { return }
        openServer(origin: origin, targetUrl: url, navigateIfLoaded: true)
    }

    private func openServer(origin: String, targetUrl: URL, navigateIfLoaded: Bool) {
        switcherOpen = false
        if let existing = serverViews[origin] {
            serverOrder.removeAll { $0 == origin }
            serverOrder.append(origin)
            if navigateIfLoaded {
                existing.load(URLRequest(url: targetUrl))
            }
        } else {
            if serverOrder.count >= maxLiveServers, let oldest = serverOrder.first(where: { $0 != origin }) {
                evictServer(origin: oldest)
            }
            guard let created = makeServerWebView(origin: origin, initialUrl: targetUrl) else { return }
            serverViews[origin] = created
            serverOrder.append(origin)
        }
        activeOrigin = origin
        tellSwitcherActive()
        layoutPages()
    }

    private func evictServer(origin: String) {
        serverObservations.removeValue(forKey: origin)
        serverOrder.removeAll { $0 == origin }
        if let view = serverViews.removeValue(forKey: origin) {
            finishLaunchingServer(view)
            view.configuration.userContentController.removeScriptMessageHandler(forName: "zugoidHost", contentWorld: .page)
            view.removeFromSuperview()
        }
        if activeOrigin == origin {
            activeOrigin = nil
            switcherOpen = false
        }
    }

    func evictRemovedServers(keeping kept: Set<String>) {
        let stale = serverOrder.filter { !kept.contains($0) }
        for origin in stale {
            evictServer(origin: origin)
        }
        switcherView?.evaluateJavaScript("window.__ZUGOID_RAIL__?.refresh?.()")
        tellSwitcherActive()
        layoutPages()
    }

    private func tellSwitcherActive() {
        let value = activeOrigin.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }.flatMap { String(data: $0, encoding: .utf8) } ?? "null"
        switcherView?.evaluateJavaScript("window.__ZUGOID_RAIL__?.setActive(\(value))")
    }

    func openSwitcher() {
        installSwitcher()
        guard activeOrigin != nil else { return }
        switcherOpen = true
        switcherView?.evaluateJavaScript("window.__ZUGOID_RAIL__?.refresh?.()")
        tellSwitcherActive()
        layoutPages()
    }

    func closeSwitcher() {
        switcherOpen = false
        layoutPages()
    }

    func railMessage(_ body: String) {
        guard let data = body.data(using: .utf8), let message = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        switch message["type"] as? String {
        case "ready": tellSwitcherActive()
        case "list": showServers()
        case "close": closeSwitcher()
        case "open":
            guard let origin = message["origin"] as? String, ZugoidShareStore.servers.contains(where: { $0.origin == origin }) else { return }
            openServer(origin: origin)
        default: break
        }
    }

    /// Kept for backward compatibility with older Servers; mobile navigation uses the Arc Hub and bottom sheet switcher.
    func setRail(wanted: Bool) {
        let _ = wanted
    }

    private func layoutPages() {
        guard let listView = webView, let container = listView.superview else { return }
        installSwitcher()
        let bounds = container.bounds
        let height = min(bounds.height, max(0, keyboardTop ?? bounds.height))
        let contentFrame = CGRect(x: 0, y: 0, width: bounds.width, height: height)

        if listView.frame != contentFrame { listView.frame = contentFrame }
        listView.isHidden = activeOrigin != nil

        for (origin, view) in serverViews {
            let isCurrent = origin == activeOrigin
            if view.frame != contentFrame { view.frame = contentFrame }
            view.isHidden = !isCurrent
        }

        if let sheet = switcherView {
            sheet.frame = bounds
            sheet.isHidden = !switcherOpen || activeOrigin == nil
            if !sheet.isHidden {
                container.bringSubviewToFront(sheet)
            }
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutPages()
        if let cover = launchCover { cover.superview?.bringSubviewToFront(cover) }
    }

    private var shareUploaders: [ZugoidShareUploader] = []

    /// Sends in the background: the person is already somewhere else in the app, so only a problem reaches them.
    func send(file: URL, name: String, server: ZugoidShareServer, token: String, marks: (file: URL, contentType: String)) {
        let uploader = ZugoidShareUploader()
        shareUploaders.append(uploader)
        uploader.upload(file: file, name: name, server: server, token: token, marks: marks)
    }

    /// False when no file is waiting, or the page already shows it.
    func openPendingShare() -> Bool {
        guard let upload = ZugoidShareStore.pendingUpload, let start = bridge?.config.appStartServerURL else { return false }
        activeOrigin = nil
        switcherOpen = false
        layoutPages()
        if shownShare == upload.file, webView?.url?.lastPathComponent == "mark.html" { return true }
        shownShare = upload.file
        webView?.load(URLRequest(url: start.appendingPathComponent("mark.html")))
        return true
    }
    private var shownShare: String?

    func showServers() {
        activeOrigin = nil
        switcherOpen = false
        layoutPages()
        guard let listView = webView, let list = bridge?.config.appStartServerURL else { return }
        if listView.url?.scheme != list.scheme || listView.url?.lastPathComponent == "mark.html" {
            var components = URLComponents(url: list, resolvingAgainstBaseURL: false)
            components?.fragment = "servers"
            if let url = components?.url { listView.load(URLRequest(url: url)) }
        }
    }

    func openExternal(_ url: URL) {
        let safari = SFSafariViewController(url: url)
        present(safari, animated: true)
    }

    private func setAppBadge(_ count: Int) {
        let clamped = max(0, count)
        if #available(iOS 16.0, *) {
            UNUserNotificationCenter.current().setBadgeCount(clamped) { _ in }
        } else {
            UIApplication.shared.applicationIconBadgeNumber = clamped
        }
    }

    func handleHostMessage(origin: String, payload: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard let type = payload["type"] as? String else { return reply(nil, "Invalid message") }
        switch type {
        case "showServers":
            showServers()
            reply(nil, nil)
        case "openSwitcher":
            openSwitcher()
            reply(nil, nil)
        case "openExternal":
            if let raw = payload["url"] as? String, let url = URL(string: raw),
               url.scheme == "https" || url.scheme == "http" {
                openExternal(url)
            }
            reply(nil, nil)
        case "serverNeedingKey":
            if let server = ZugoidShareStore.servers.first(where: { $0.origin == origin }),
               ZugoidShareStore.key(for: origin) == nil {
                reply(["serverId": server.id], nil)
            } else {
                reply([:], nil)
            }
        case "saveKey":
            guard let token = payload["token"] as? String,
                  ZugoidShareStore.servers.contains(where: { $0.origin == origin }) else {
                return reply(nil, "This page isn’t a Server on this device")
            }
            ZugoidShareStore.saveKey(token, for: origin) ? reply(nil, nil) : reply(nil, "Could not save the key")
        case "notificationStatus":
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                DispatchQueue.main.async {
                    switch settings.authorizationStatus {
                    case .authorized, .provisional, .ephemeral: reply(["status": "subscribed"], nil)
                    case .denied: reply(["status": "blocked"], nil)
                    default: reply(["status": "prompt"], nil)
                    }
                }
            }
        case "enableNotifications":
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
                DispatchQueue.main.async {
                    reply(["status": granted ? "subscribed" : "blocked"], nil)
                }
            }
        case "disableNotifications":
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
            setAppBadge(0)
            reply(nil, nil)
        case "setBadge":
            let count = (payload["count"] as? Int) ?? 0
            setAppBadge(count)
            reply(nil, nil)
        case "notify":
            let content = UNMutableNotificationContent()
            content.title = (payload["title"] as? String) ?? ""
            content.body = (payload["body"] as? String) ?? ""
            content.sound = .default
            if let badge = payload["badge"] as? Int { content.badge = NSNumber(value: badge) }
            if let thread = payload["threadIdentifier"] as? String { content.threadIdentifier = thread }
            if let url = payload["url"] as? String { content.userInfo = ["url": url] }
            let id = (payload["id"] as? String) ?? UUID().uuidString
            let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(request) { _ in }
            reply(nil, nil)
        default:
            reply(nil, "Unknown host action")
        }
    }
}

/// Holds the controller weakly: a content controller keeps its handlers for as long as it lives.
private class ZugoidRailMessages: NSObject, WKScriptMessageHandler {
    private weak var controller: ZugoidBridgeViewController?
    init(controller: ZugoidBridgeViewController) { self.controller = controller }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? String else { return }
        controller?.railMessage(body)
    }
}

/// Scoped bridge handler for one pooled Server WKWebView; verifies origin on every call.
private class ZugoidHostMessages: NSObject, WKScriptMessageHandlerWithReply {
    private weak var controller: ZugoidBridgeViewController?
    private let expectedOrigin: String
    init(controller: ZugoidBridgeViewController, expectedOrigin: String) {
        self.controller = controller
        self.expectedOrigin = expectedOrigin
    }
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url,
              let scheme = url.scheme?.lowercased(),
              let host = url.host,
              "\(scheme)://\(host)" + (url.port.map { ":\($0)" } ?? "") == expectedOrigin,
              let payload = message.body as? [String: Any],
              let controller = controller else {
            return replyHandler(nil, "Unauthorized origin")
        }
        controller.handleHostMessage(origin: expectedOrigin, payload: payload, reply: replyHandler)
    }
}
