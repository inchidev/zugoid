mod device;
mod portal;
mod portal_host;
mod share;

use std::sync::Mutex;
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{Menu, MenuItem};
use tauri::plugin::Builder as PluginBuilder;
use tauri::webview::{PageLoadEvent, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, TitleBarStyle, Url, Webview, WebviewUrl, Window, WindowEvent};

/// The window controls are centered at 38 points from the leading edge.
const RAIL_WIDTH: f64 = 76.0;
const RELOAD_SERVER_MENU_ID: &str = "reload-server";
const SWITCHER_WIDTH: f64 = 268.0;
const SWITCHER_MAX_HEIGHT: f64 = 380.0;
/// Maximum number of Server WebViews kept alive simultaneously in memory.
const MAX_LIVE_SERVERS: usize = 6;

#[derive(Default)]
struct ServerPoolState {
    active_origin: Option<String>,
    /// Origins whose child WebViews are currently alive in the window, oldest first.
    lru: Vec<String>,
    rail_visible: bool,
    switcher_open: bool,
}

#[derive(Default)]
struct ServerPool(Mutex<ServerPoolState>);

fn server_webview_label(origin: &str) -> String {
    // Deterministic FNV-1a 64-bit hash so every origin maps to one stable child WebView label.
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in origin.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("server-{hash:016x}")
}

fn reload_active_server<R: Runtime>(app: &AppHandle<R>) {
    let pool = app.state::<ServerPool>();
    let origin = pool.0.lock().ok().and_then(|state| state.active_origin.clone());
    let Some(view) = origin.and_then(|origin| app.get_webview(&server_webview_label(&origin))) else {
        return;
    };
    let _ = view.eval(r#"
        if (window.dispatchEvent(new Event('zugoid:native-reload', { cancelable: true }))) {
            const update = document.querySelector('[data-client-update-action]');
            if (update) update.click();
            else if (!document.querySelector('[data-update-blocked="true"], [data-uploading="true"], [aria-busy="true"]')) location.reload();
        }
    "#);
}

fn normalize_origin(origin: &str) -> Result<(String, Url), String> {
    let url = Url::parse(origin).map_err(|error| error.to_string())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err("Zugoid servers must use HTTPS".into());
    }
    let normalized = url.origin().ascii_serialization();
    let root = Url::parse(&format!("{normalized}/")).map_err(|error| error.to_string())?;
    Ok((normalized, root))
}

fn allow_origin<R: Runtime>(app: &AppHandle<R>, origin: &str) -> Result<String, String> {
    let (origin, _) = normalize_origin(origin)?;
    app.add_capability(
        CapabilityBuilder::new(format!("server-{origin}"))
            .remote(format!("{origin}/*"))
            .window("main")
            .permission("core:default")
            .permission("core:window:allow-start-dragging")
            .permission("core:window:allow-set-badge-count")
            .permission("notification:default")
            .permission("opener:default")
            .permission("allow-server-needing-key")
            .permission("allow-save-recording-key")
            .permission("allow-show-server-list")
            .permission("allow-open-switcher")
            .permission("allow-toggle-rail")
            .permission("allow-rail-visible")
            .permission("allow-open-server-index")
            // Ask to share a window of this Mac: the app checks the link and asks the person.
            .permission("allow-portal-share")
            .permission("allow-device-pair"),
    )
    .map_err(|error| error.to_string())?;
    Ok(origin)
}

/// A page bundled in the app itself. wry uses `tauri://localhost` or its `http://tauri.localhost`
/// workaround, and `tauri dev` serves the same files from a loopback dev server.
pub fn is_app_url(url: &Url) -> bool {
    if url.scheme() == "tauri" || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost")) {
        return true;
    }
    cfg!(debug_assertions) && url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
}

fn is_trusted_chrome<R: Runtime>(webview: &Webview<R>) -> bool {
    matches!(webview.label(), "main" | "rail" | "switcher")
        && webview.url().map(|url| is_app_url(&url)).unwrap_or(false)
}

/// Grants the injected bridge's permissions to one Server's origin. Only the
/// bundled Server list and the rail/switcher may call this; other pages get no native access.
#[tauri::command]
fn allow_server(app: AppHandle, webview: Webview, origin: String) -> Result<(), String> {
    if !is_trusted_chrome(&webview) {
        return Err("Only the Server list can allow a Server".into());
    }
    allow_origin(&app, &origin)?;
    Ok(())
}

fn notify_rail_state<R: Runtime>(app: &AppHandle<R>, visible: bool) {
    let pool = app.state::<ServerPool>();
    let origins: Vec<String> = pool.0.lock().map(|state| state.lru.clone()).unwrap_or_default();
    let script = format!(
        "window.__ZUGOID_NATIVE_RAIL_SHOWN__ = {visible}; window.dispatchEvent(new CustomEvent('zugoid:native-rail', {{ detail: {visible} }}));"
    );
    for origin in origins {
        if let Some(view) = app.get_webview(&server_webview_label(&origin)) {
            let _ = view.eval(&script);
        }
    }
    for chrome in ["rail", "switcher"] {
        if let Some(view) = app.get_webview(chrome) {
            let _ = view.eval(format!("window.__ZUGOID_RAIL__?.setRailVisible?.({visible})"));
        }
    }
}

fn sync_rail_active<R: Runtime>(app: &AppHandle<R>) {
    let (active, rail_visible) = app
        .state::<ServerPool>()
        .0
        .lock()
        .map(|state| (state.active_origin.clone(), state.rail_visible))
        .unwrap_or((None, false));
    let value = serde_json::to_string(&active).unwrap_or_else(|_| "null".into());
    for chrome in ["rail", "switcher"] {
        if let Some(view) = app.get_webview(chrome) {
            let _ = view.eval(format!(
                "window.__ZUGOID_RAIL__?.setActive({value}); window.__ZUGOID_RAIL__?.setRailVisible?.({rail_visible});"
            ));
        }
    }
}

fn open_pooled_server<R: Runtime>(app: &AppHandle<R>, origin: &str) -> Result<(), String> {
    let (normalized, root_url) = normalize_origin(origin)?;
    allow_origin(app, &normalized)?;
    let label = server_webview_label(&normalized);
    let window = app.get_window("main").ok_or("No main window")?;

    let (evict_label, rail_visible) = {
        let pool = app.state::<ServerPool>();
        let mut state = pool.0.lock().map_err(|error| error.to_string())?;
        state.switcher_open = false;
        let existed = state.lru.iter().any(|item| item == &normalized);
        state.lru.retain(|item| item != &normalized);
        state.lru.push(normalized.clone());
        let mut evict = None;
        if !existed && state.lru.len() > MAX_LIVE_SERVERS {
            let oldest = state.lru.remove(0);
            evict = Some(server_webview_label(&oldest));
        }
        state.active_origin = Some(normalized.clone());
        (evict, state.rail_visible)
    };

    if let Some(old_label) = evict_label {
        if let Some(old_view) = app.get_webview(&old_label) {
            let _ = old_view.close();
        }
    }

    if app.get_webview(&label).is_none() {
        let scale = window.scale_factor().unwrap_or(1.0);
        let size = window.inner_size().map_err(|error| error.to_string())?.to_logical::<f64>(scale);
        let left = if rail_visible { RAIL_WIDTH } else { 0.0 };
        let app_handle = app.clone();
        let builder = WebviewBuilder::new(&label, WebviewUrl::External(root_url))
            .disable_drag_drop_handler()
            .on_page_load(move |view, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                let visible = app_handle.state::<ServerPool>().0.lock().map(|state| state.rail_visible).unwrap_or(false);
                let _ = view.eval(format!(
                    "window.__ZUGOID_NATIVE_RAIL_SHOWN__ = {visible}; window.dispatchEvent(new CustomEvent('zugoid:native-rail', {{ detail: {visible} }}));"
                ));
            }
        });
        window
            .add_child(builder, LogicalPosition::new(left, 0.0), LogicalSize::new((size.width - left).max(1.0), size.height))
            .map_err(|error| error.to_string())?;
    }

    sync_rail_active(app);
    lay_out(&window);
    if let Some(view) = app.get_webview(&label) {
        let _ = view.set_focus();
    }
    Ok(())
}

pub fn show_list_page<R: Runtime>(app: &AppHandle<R>, target: &str) {
    if let Ok(mut state) = app.state::<ServerPool>().0.lock() {
        state.active_origin = None;
        state.switcher_open = false;
    }
    if let Some(list_view) = app.get_webview("main") {
        let current = list_view.url().ok().map(|url| url.to_string());
        let target = if let (Ok(wanted), Ok(now)) = (Url::parse(target), list_view.url()) {
            if is_app_url(&now) && now.scheme() != "tauri" && wanted.scheme() == "tauri" {
                let mut rewritten = now.clone();
                rewritten.set_path(wanted.path());
                rewritten.set_query(wanted.query());
                rewritten.set_fragment(wanted.fragment());
                rewritten.to_string()
            } else { target.to_string() }
        } else { target.to_string() };
        if current.as_deref() != Some(target.as_str()) {
            if let Ok(url) = Url::parse(&target) {
                let _ = list_view.navigate(url);
            }
        }
        let _ = list_view.set_focus();
    }
    sync_rail_active(app);
    if let Some(window) = app.get_window("main") {
        lay_out(&window);
    }
}

pub fn evict_removed_servers<R: Runtime>(app: &AppHandle<R>, kept_origins: &[String]) {
    let removed: Vec<String> = {
        let pool = app.state::<ServerPool>();
        let Ok(mut state) = pool.0.lock() else { return };
        let mut drop_origins = Vec::new();
        state.lru.retain(|origin| {
            if kept_origins.iter().any(|kept| kept == origin) {
                true
            } else {
                drop_origins.push(origin.clone());
                false
            }
        });
        if let Some(active) = &state.active_origin {
            if !kept_origins.iter().any(|kept| kept == active) {
                state.active_origin = None;
                state.switcher_open = false;
            }
        }
        drop_origins
    };
    for origin in removed {
        if let Some(view) = app.get_webview(&server_webview_label(&origin)) {
            let _ = view.close();
        }
    }
    for chrome in ["rail", "switcher"] {
        if let Some(view) = app.get_webview(chrome) {
            let _ = view.eval("window.__ZUGOID_RAIL__?.refresh?.()");
        }
    }
    sync_rail_active(app);
    if let Some(window) = app.get_window("main") {
        lay_out(&window);
    }
}

#[tauri::command]
fn open_server(app: AppHandle, webview: Webview, origin: String) -> Result<(), String> {
    if !is_trusted_chrome(&webview) {
        return Err("Only the Server list or switcher can open a Server".into());
    }
    open_pooled_server(&app, &origin)
}

#[tauri::command]
fn open_server_index(app: AppHandle, index: usize) -> Result<(), String> {
    if let Some(origin) = share::server_origin_at(&app, index) {
        open_pooled_server(&app, &origin)?;
    }
    Ok(())
}

#[tauri::command]
fn show_server_list(app: AppHandle) -> Result<(), String> {
    show_list_page(&app, "tauri://localhost/index.html#servers");
    Ok(())
}

#[tauri::command]
fn open_switcher(app: AppHandle) -> Result<(), String> {
    let should_show = {
        let pool = app.state::<ServerPool>();
        let mut state = pool.0.lock().map_err(|error| error.to_string())?;
        if state.active_origin.is_none() {
            return Ok(());
        }
        state.switcher_open = !state.switcher_open;
        state.switcher_open
    };
    if should_show {
        if let Some(switcher) = app.get_webview("switcher") {
            let _ = switcher.eval("window.__ZUGOID_RAIL__?.refresh?.()");
        }
        sync_rail_active(&app);
    }
    if let Some(window) = app.get_window("main") {
        lay_out(&window);
    }
    if should_show {
        if let Some(switcher) = app.get_webview("switcher") {
            let _ = switcher.set_focus();
        }
    }
    Ok(())
}

#[tauri::command]
fn close_switcher(app: AppHandle) -> Result<(), String> {
    if let Ok(mut state) = app.state::<ServerPool>().0.lock() {
        state.switcher_open = false;
    }
    if let Some(window) = app.get_window("main") {
        lay_out(&window);
    }
    Ok(())
}

#[tauri::command]
fn toggle_rail(app: AppHandle) -> Result<bool, String> {
    let next = {
        let pool = app.state::<ServerPool>();
        let mut state = pool.0.lock().map_err(|error| error.to_string())?;
        state.rail_visible = !state.rail_visible;
        state.switcher_open = false;
        state.rail_visible
    };
    let _ = share::set_rail_visible(&app, next);
    notify_rail_state(&app, next);
    if let Some(window) = app.get_window("main") {
        lay_out(&window);
    }
    Ok(next)
}

#[tauri::command]
fn rail_visible(app: AppHandle) -> Result<bool, String> {
    let pool = app.state::<ServerPool>();
    let visible = pool.0.lock().map_err(|error| error.to_string())?.rail_visible;
    Ok(visible)
}

/// Only the rail or switcher may use these: they are the app's own pages, in their own WebViews.
fn from_rail<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    matches!(webview.label(), "rail" | "switcher")
        .then_some(())
        .ok_or_else(|| "Only the Server rail can do this".to_string())
}

#[tauri::command]
fn rail_open(app: AppHandle, webview: Webview, origin: String) -> Result<(), String> {
    from_rail(&webview)?;
    open_pooled_server(&app, &origin)
}

#[tauri::command]
fn rail_list(app: AppHandle, webview: Webview) -> Result<(), String> {
    from_rail(&webview)?;
    show_list_page(&app, "tauri://localhost/index.html#servers");
    Ok(())
}

#[tauri::command]
fn rail_active(app: AppHandle, webview: Webview) -> Result<Option<String>, String> {
    from_rail(&webview)?;
    let active = app.state::<ServerPool>().0.lock().map_err(|error| error.to_string())?.active_origin.clone();
    Ok(active)
}

/// Lays out the active Server WebView (or bundled list), the optional left Server rail,
/// and the floating Server switcher dropdown.
fn lay_out<R: Runtime>(window: &Window<R>) {
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else { return };
    let (active_origin, lru, rail_visible, switcher_open) = window
        .state::<ServerPool>()
        .0
        .lock()
        .map(|state| (state.active_origin.clone(), state.lru.clone(), state.rail_visible, state.switcher_open))
        .unwrap_or((None, Vec::new(), false, false));

    let show_rail = active_origin.is_some() && rail_visible;
    let left = if show_rail { (RAIL_WIDTH * scale).round() as u32 } else { 0 };
    let content_width = size.width.saturating_sub(left).max(1);

    if let Some(rail) = window.get_webview("rail") {
        let _ = rail.set_position(PhysicalPosition::new(0, 0));
        let _ = rail.set_size(PhysicalSize::new(left.max(1), size.height.max(1)));
        let _ = if show_rail { rail.show() } else { rail.hide() };
    }

    if let Some(list_view) = window.get_webview("main") {
        let _ = list_view.set_position(PhysicalPosition::new(0, 0));
        let _ = list_view.set_size(PhysicalSize::new(size.width.max(1), size.height.max(1)));
        let _ = if active_origin.is_none() { list_view.show() } else { list_view.hide() };
    }

    for origin in lru {
        if let Some(view) = window.get_webview(&server_webview_label(&origin)) {
            let is_active = active_origin.as_deref() == Some(origin.as_str());
            let _ = view.set_position(PhysicalPosition::new(left as i32, 0));
            let _ = view.set_size(PhysicalSize::new(content_width, size.height.max(1)));
            let _ = if is_active { view.show() } else { view.hide() };
        }
    }

    if let Some(switcher) = window.get_webview("switcher") {
        let show_switcher = active_origin.is_some() && switcher_open;
        let x = left as i32 + (12.0 * scale).round() as i32;
        let y = (46.0 * scale).round() as i32;
        let w = (SWITCHER_WIDTH * scale).round() as u32;
        let max_h = (size.height as f64 - 64.0 * scale).max(180.0);
        let h = (SWITCHER_MAX_HEIGHT * scale).min(max_h).round() as u32;
        let _ = switcher.set_position(PhysicalPosition::new(x, y));
        let _ = switcher.set_size(PhysicalSize::new(w.max(1), h.max(1)));
        let _ = if show_switcher { switcher.show() } else { switcher.hide() };
    }
}

fn open_window(app: &tauri::App) -> tauri::Result<()> {
    let initial_rail = share::get_rail_visible(app.handle());
    if let Ok(mut state) = app.state::<ServerPool>().0.lock() {
        state.rail_visible = initial_rail;
    }

    let window = WindowBuilder::new(app, "main")
        .title("Zugoid")
        .inner_size(1280.0, 800.0)
        .min_inner_size(900.0, 600.0)
        .center()
        .resizable(true)
        .hidden_title(true)
        .title_bar_style(TitleBarStyle::Overlay)
        .build()?;
    let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);

    let list_page = WebviewBuilder::new("main", WebviewUrl::App("index.html".into()));
    let rail = WebviewBuilder::new("rail", WebviewUrl::App("rail.html".into()));
    let switcher = WebviewBuilder::new("switcher", WebviewUrl::App("rail.html?mode=dropdown".into()));

    window.add_child(list_page, LogicalPosition::new(0.0, 0.0), size)?;
    window.add_child(rail, LogicalPosition::new(0.0, 0.0), LogicalSize::new(RAIL_WIDTH, size.height))?;
    window.add_child(switcher, LogicalPosition::new(12.0, 46.0), LogicalSize::new(SWITCHER_WIDTH, SWITCHER_MAX_HEIGHT))?;

    lay_out(&window);
    let handle = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) {
            lay_out(&handle);
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .menu(|app| {
            let menu = Menu::default(app)?;
            let reload = MenuItem::with_id(app, RELOAD_SERVER_MENU_ID, "Reload Server", true, Some("CmdOrCtrl+R"))?;
            for item in menu.items()? {
                if let Some(submenu) = item.as_submenu() {
                    if submenu.text()? == "View" {
                        submenu.insert(&reload, 0)?;
                        break;
                    }
                }
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == RELOAD_SERVER_MENU_ID {
                reload_active_server(app);
            }
        })
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            PluginBuilder::<tauri::Wry>::new("server-bridge")
                .js_init_script(include_str!("../../www/native-bridge.js").to_string())
                .build(),
        )
        .manage(share::SharedFile::default())
        .manage(ServerPool::default())
        .setup(|app| {
            open_window(app)?;
            device::spawn(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            allow_server,
            open_server,
            open_server_index,
            show_server_list,
            open_switcher,
            close_switcher,
            toggle_rail,
            rail_visible,
            rail_open,
            rail_list,
            rail_active,
            share::sync_servers,
            share::server_needing_key,
            share::save_recording_key,
            share::pending_page,
            share::pending_share,
            share::shared_file_bytes,
            share::cancel_share,
            share::recording_limits,
            share::transcribe,
            share::send_marked,
            portal::portal_share,
            device::device_pair,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Zugoid")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let mut files = Vec::new();
                for url in urls {
                    if url.scheme() == "zugoid" && url.host_str() == Some("portal") {
                        let app = app.clone();
                        let link = url.to_string();
                        tauri::async_runtime::spawn(async move {
                            if let Err(message) = portal::open_link(&app, link).await {
                                portal::report_error(&app, &message);
                            }
                        });
                    }
                    else {
                        files.push(url);
                    }
                }
                if !files.is_empty() {
                    share::receive(app, files);
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
