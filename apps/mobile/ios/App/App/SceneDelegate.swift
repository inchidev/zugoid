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
        let controller = ZugoidRootViewController()
        window.rootViewController = controller
        controller.installLaunchCover(in: window)
        self.window = window
        window.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    // A file just shared opens the app's own marking page. At launch the Server list asks for it
    // instead, so it can't race the list reopening the last Server.
    func sceneDidBecomeActive(_ scene: UIScene) {
        guard ZugoidSharePlugin.listIsUp, let controller = window?.rootViewController as? ZugoidRootViewController else { return }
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

/// Capacitor's own bridge controller, hosted as a child inside `ZugoidRootViewController`
/// so the bundled Server list and every pooled Server WKWebView each sit inside a proper
/// UIViewController responder chain (required by WebKit to present file/photo pickers).
class ZugoidBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(ZugoidSharePlugin())
        if let url = Bundle.main.url(forResource: "native-bridge", withExtension: "js", subdirectory: "public"),
           let source = try? String(contentsOf: url, encoding: .utf8) {
            webView?.configuration.userContentController.addUserScript(
                WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )
        }
    }
}

/// Hosts Capacitor's bundled Server list alongside a live LRU pool of Server WKWebViews
/// (each owned by a child UIViewController so `<input type="file">`, photo pickers,
/// alerts, and media permissions present natively), plus an isolated bottom-sheet switcher.
class ZugoidRootViewController: UIViewController, WKUIDelegate, WKNavigationDelegate {
    private let maxLiveServers = 3
    private let bridgeController = ZugoidBridgeViewController()
    private var serverControllers: [String: UIViewController] = [:]
    private var serverViews: [String: WKWebView] = [:]
    private var serverObservations: [String: NSKeyValueObservation] = [:]
    private var serverOrder: [String] = []
    private var activeOrigin: String? {
        didSet {
            if (oldValue == nil) != (activeOrigin == nil) {
                setNeedsStatusBarAppearanceUpdate()
            }
        }
    }
    private var keyboardTop: CGFloat?

    private var switcherView: WKWebView?
    private var switcherOpen = false
    private let selectionFeedback = UISelectionFeedbackGenerator()
    private let lightImpact = UIImpactFeedbackGenerator(style: .light)
    private let mediumImpact = UIImpactFeedbackGenerator(style: .medium)
    private lazy var bridgeScriptSource: String? = {
        guard let url = Bundle.main.url(forResource: "native-bridge", withExtension: "js", subdirectory: "public") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }()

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
        setNeedsStatusBarAppearanceUpdate()
    }

    private func finishLaunchingServer(_ webView: WKWebView) {
        guard webView === launchingServer else { return }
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

    /// Recover automatically if iOS terminates a WebView's WebContent process under memory pressure
    /// (for example while decoding a large photo), rather than leaving a solid black screen.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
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

    override var preferredStatusBarStyle: UIStatusBarStyle {
        launchCover != nil || activeOrigin != nil ? .lightContent : .default
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        addChild(bridgeController)
        bridgeController.view.frame = view.bounds
        bridgeController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(bridgeController.view)
        bridgeController.didMove(toParent: self)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(keyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(keyboardWillHide(_:)),
            name: UIResponder.keyboardWillHideNotification,
            object: nil
        )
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
        guard let end = (notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
        let converted = view.convert(end, from: nil)
        // Only shrink above an actual on-screen keyboard intersecting the bottom of our view.
        // System modal sheets (such as PHPickerViewController) can emit empty/zero frames on dismiss.
        if converted.isEmpty || converted.height < 44 || converted.minY <= 0 || converted.minY >= view.bounds.height - 1 {
            keyboardTop = nil
        } else {
            keyboardTop = converted.minY
        }
        let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let curve = notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
        UIView.animate(withDuration: duration, delay: 0, options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState]) {
            self.layoutPages()
            self.view.layoutIfNeeded()
        }
    }

    @objc private func keyboardWillHide(_ notification: Notification) {
        guard keyboardTop != nil else { return }
        keyboardTop = nil
        let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let curve = notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
        UIView.animate(withDuration: duration, delay: 0, options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState]) {
            self.layoutPages()
            self.view.layoutIfNeeded()
        }
    }

    private func installSwitcher() {
        guard switcherView == nil,
              let listView = bridgeController.webView,
              let start = bridgeController.bridge?.config.appStartServerURL,
              let scheme = start.scheme else { return }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = listView.configuration.websiteDataStore
        configuration.setURLSchemeHandler(listView.configuration.urlSchemeHandler(forURLScheme: scheme), forURLScheme: scheme)
        configuration.userContentController.add(ZugoidRailMessages(controller: self), name: "zugoidRail")
        let sheet = WKWebView(frame: view.bounds, configuration: configuration)
        sheet.isOpaque = false
        sheet.backgroundColor = .clear
        sheet.scrollView.backgroundColor = .clear
        sheet.scrollView.isScrollEnabled = false
        sheet.scrollView.contentInsetAdjustmentBehavior = .never
        sheet.isHidden = true
        view.addSubview(sheet)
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
        guard let listView = bridgeController.webView else { return nil }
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
        let webView = WKWebView(frame: view.bounds, configuration: configuration)
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.isOpaque = true
        webView.backgroundColor = .black
        webView.scrollView.backgroundColor = .black
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.allowsBackForwardNavigationGestures = false
        // WebKit scrolls the page up to show a focused input before the Client has laid out at its new height.
        let observation = webView.scrollView.observe(\.contentOffset) { [weak webView] scrollView, _ in
            guard scrollView.contentOffset != .zero, webView?.url?.scheme?.hasPrefix("http") == true else { return }
            scrollView.contentOffset = .zero
        }
        serverObservations[origin] = observation

        // Host each pooled WKWebView in its own child UIViewController so iOS file/photo pickers
        // (`<input type="file">`), sheets, and alerts find a live presenter in the responder chain.
        let child = UIViewController()
        child.view = webView
        addChild(child)
        if let sheet = switcherView {
            view.insertSubview(child.view, belowSubview: sheet)
        } else {
            view.addSubview(child.view)
        }
        child.didMove(toParent: self)
        serverControllers[origin] = child

        if let cover = launchCover {
            launchingServer = webView
            cover.superview?.bringSubviewToFront(cover)
        }
        webView.load(URLRequest(url: initialUrl))
        return webView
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
            view.uiDelegate = nil
            view.navigationDelegate = nil
            view.configuration.userContentController.removeScriptMessageHandler(forName: "zugoidHost", contentWorld: .page)
        }
        if let child = serverControllers.removeValue(forKey: origin) {
            child.willMove(toParent: nil)
            child.view.removeFromSuperview()
            child.removeFromParent()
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
        triggerHaptic("light")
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
        case "list":
            triggerHaptic("selection")
            showServers()
        case "close": closeSwitcher()
        case "open":
            guard let origin = message["origin"] as? String, ZugoidShareStore.servers.contains(where: { $0.origin == origin }) else { return }
            triggerHaptic("selection")
            openServer(origin: origin)
        default: break
        }
    }

    /// Kept for backward compatibility with older Servers; mobile navigation uses the Arc Hub and bottom sheet switcher.
    func setRail(wanted: Bool) {
        let _ = wanted
    }

    private func layoutPages() {
        installSwitcher()
        let bounds = view.bounds
        let height = min(bounds.height, max(0, keyboardTop ?? bounds.height))
        let contentFrame = CGRect(x: 0, y: 0, width: bounds.width, height: height)

        if bridgeController.view.frame != contentFrame { bridgeController.view.frame = contentFrame }
        bridgeController.view.isHidden = activeOrigin != nil

        for (origin, webView) in serverViews {
            let isCurrent = origin == activeOrigin
            if webView.frame != contentFrame { webView.frame = contentFrame }
            webView.isHidden = !isCurrent
        }

        if let sheet = switcherView {
            sheet.frame = bounds
            sheet.isHidden = !switcherOpen || activeOrigin == nil
            if !sheet.isHidden {
                view.bringSubviewToFront(sheet)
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
        guard let upload = ZugoidShareStore.pendingUpload, let start = bridgeController.bridge?.config.appStartServerURL else { return false }
        activeOrigin = nil
        switcherOpen = false
        layoutPages()
        if shownShare == upload.file, bridgeController.webView?.url?.lastPathComponent == "mark.html" { return true }
        shownShare = upload.file
        bridgeController.webView?.load(URLRequest(url: start.appendingPathComponent("mark.html")))
        return true
    }
    private var shownShare: String?

    func showServers() {
        activeOrigin = nil
        switcherOpen = false
        layoutPages()
        guard let listView = bridgeController.webView, let list = bridgeController.bridge?.config.appStartServerURL else { return }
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

    // MARK: - WKUIDelegate

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url,
           url.scheme == "https" || url.scheme == "http" {
            openExternal(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) })
        present(alert, animated: true)
    }

    @available(iOS 15.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.prompt)
    }

    // MARK: - Pooled Server Host Bridge

    private func triggerHaptic(_ style: String) {
        switch style {
        case "light":
            lightImpact.impactOccurred()
            lightImpact.prepare()
        case "medium":
            mediumImpact.impactOccurred()
            mediumImpact.prepare()
        default:
            selectionFeedback.selectionChanged()
            selectionFeedback.prepare()
        }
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
        case "haptic":
            let style = (payload["style"] as? String) ?? "selection"
            triggerHaptic(style)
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
    private weak var controller: ZugoidRootViewController?
    init(controller: ZugoidRootViewController) { self.controller = controller }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? String else { return }
        controller?.railMessage(body)
    }
}

/// Scoped bridge handler for one pooled Server WKWebView; verifies origin on every call.
private class ZugoidHostMessages: NSObject, WKScriptMessageHandlerWithReply {
    private weak var controller: ZugoidRootViewController?
    private let expectedOrigin: String
    init(controller: ZugoidRootViewController, expectedOrigin: String) {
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
