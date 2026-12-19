//! A paired computer: the app polls its Server for `computer_use` commands and runs them through
//! the cua-driver installed beside Zugoid (or in the app bundle), reporting the result back.
//! Config lives in `device.json` in the app's data folder: { "server", "deviceId", "token" }.

use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url, Webview};

#[derive(Clone, Deserialize)]
struct DeviceConfig {
    server: String,
    #[serde(rename = "deviceId")]
    device_id: String,
    token: String,
}

#[derive(Deserialize)]
struct PollResponse {
    command: Option<DeviceCommand>,
}

#[derive(Clone, Deserialize, Serialize)]
struct DeviceCommand {
    id: String,
    tool: String,
    #[serde(default)]
    args: Value,
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("ZUGOID_DEVICE_CONFIG") {
        return Some(PathBuf::from(explicit));
    }
    app.path().app_data_dir().ok().map(|dir| dir.join("device.json"))
}

fn read_config(app: &AppHandle) -> Option<DeviceConfig> {
    let path = config_path(app)?;
    let bytes = std::fs::read(path).ok()?;
    let config: DeviceConfig = serde_json::from_slice(&bytes).ok()?;
    let server = config.server.trim_end_matches('/');
    if !(server.starts_with("https://") || server.starts_with("http://127.0.0.1") || server.starts_with("http://localhost")) {
        return None;
    }
    Some(DeviceConfig { server: server.to_string(), ..config })
}

fn driver_path() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("ZUGOID_CUA_DRIVER") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Some(path);
        }
    }
    if let Ok(current) = std::env::current_exe() {
        if let Some(dir) = current.parent() {
            for candidate in [dir.join("CuaDriver.app/Contents/MacOS/cua-driver"), dir.join("../Helpers/CuaDriver.app/Contents/MacOS/cua-driver"), dir.join("cua-driver")] {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    let installed = PathBuf::from("/Applications/CuaDriver.app/Contents/MacOS/cua-driver");
    if installed.is_file() {
        return Some(installed);
    }
    let path_var = std::env::var_os("PATH")?;
    std::env::split_paths(&path_var).map(|dir| dir.join("cua-driver")).find(|candidate| candidate.is_file())
}

fn image_dims(jpeg_path: &std::path::Path) -> (u32, u32) {
    let Ok(output) = Command::new("sips").args(["-g", "pixelWidth", "-g", "pixelHeight"]).arg(jpeg_path).output() else { return (0, 0) };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut width = 0u32;
    let mut height = 0u32;
    for line in text.lines() {
        if let Some(value) = line.trim().strip_prefix("pixelWidth:") {
            width = value.trim().parse().unwrap_or(0);
        }
        if let Some(value) = line.trim().strip_prefix("pixelHeight:") {
            height = value.trim().parse().unwrap_or(0);
        }
    }
    (width, height)
}

fn compact_screenshot(value: Value) -> Value {
    let Value::Object(mut map) = value else { return value };
    let png = map.remove("screenshot_png_b64").and_then(|v| v.as_str().map(str::to_string));
    let jpeg = map.remove("screenshot_jpeg_b64").and_then(|v| v.as_str().map(str::to_string));
    // Drop any other large screenshot fields the driver may add.
    let mut other_b64 = None;
    for key in ["screenshot_b64", "image_png_b64", "image_jpeg_b64"] {
        if let Some(v) = map.remove(key).and_then(|v| v.as_str().map(str::to_string)) { other_b64 = Some(v); }
    }
    let source = png.as_deref().map(|s| (s, true)).or(jpeg.as_deref().map(|s| (s, false))).or(other_b64.as_deref().map(|s| (s, false)));
    if let Some((encoded, is_png)) = source {
        let decoded = base64::engine::general_purpose::STANDARD.decode(encoded).ok();
        let converted = decoded.as_deref().map(|bytes| compact_image_checked(bytes, is_png, &mut map));
        if let Some(Err(error)) = converted {
            map.insert("screenshot_error".into(), json!(error));
        }
    }
    Value::Object(map)
}

fn compact_image_checked(bytes: &[u8], is_png: bool, map: &mut serde_json::Map<String, Value>) -> Result<(), String> {
    let dir = std::env::temp_dir();
    let id = format!("{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    let input = dir.join(format!("zugoid-device-{id}.{}", if is_png { "png" } else { "jpg" }));
    let output = dir.join(format!("zugoid-device-{id}.out.jpg"));
    std::fs::write(&input, bytes).map_err(|error| error.to_string())?;
    let result = Command::new("sips")
        .args(["-s", "format", "jpeg", "-s", "formatOptions", "52", "-Z", "1200"])
        .arg(&input).arg("--out").arg(&output).output();
    let _ = std::fs::remove_file(&input);
    let result = result.map_err(|error| format!("sips: {error}"))?;
    if !result.status.success() {
        let _ = std::fs::remove_file(&output);
        return Err("sips could not encode the screenshot".into());
    }
    let jpeg = std::fs::read(&output).map_err(|error| error.to_string())?;
    let (width, height) = image_dims(&output);
    let _ = std::fs::remove_file(&output);
    if jpeg.len() > 360_000 {
        return Err("screenshot is still too large".into());
    }
    map.insert("screenshot_jpeg_b64".into(), json!(base64::engine::general_purpose::STANDARD.encode(&jpeg)));
    map.insert("screenshot_mime_type".into(), json!("image/jpeg"));
    if width > 0 && height > 0 {
        map.insert("screenshot_width".into(), json!(width));
        map.insert("screenshot_height".into(), json!(height));
    }
    Ok(())
}

/// Keep only JSON-safe fields; screenshots were handled by `compact_screenshot`.
fn sanitize(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map {
                if (key.ends_with("_png_b64") && key != "screenshot_png_b64") || key == "screenshot_b64" {
                    continue;
                }
                out.insert(key, sanitize(item));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(sanitize).collect()),
        other => other,
    }
}

fn prepare_args(tool: &str, args: Value) -> Value {
    let Value::Object(mut map) = args else { return args };
    let screenshot_tool = tool == "get_window_state" || tool == "get_desktop_state";
    if screenshot_tool {
        let current = map.get("max_image_dimension").and_then(Value::as_u64);
        if current.is_none() || current.unwrap_or(0) == 0 || current.unwrap_or(0) > 1280 {
            map.insert("max_image_dimension".into(), json!(1280));
        }
    }
    if tool == "get_window_state" && map.get("include_screenshot").and_then(Value::as_bool) != Some(false) {
        if !map.contains_key("screenshot_format") { map.insert("screenshot_format".into(), json!("jpeg")); }
        if !map.contains_key("screenshot_quality") { map.insert("screenshot_quality".into(), json!(60)); }
    }
    Value::Object(map)
}

async fn run_tool(tool: String, args: Value) -> Result<Value, String> {
    let driver = driver_path().ok_or_else(|| "cua-driver is not installed on this Mac".to_string())?;
    let args = prepare_args(&tool, args);
    let args_json = serde_json::to_string(&args).map_err(|error| error.to_string())?;
    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new(driver).arg("call").arg(&tool).arg(&args_json).output()
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("Could not start cua-driver: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() { format!("cua-driver failed with {}", output.status) } else { stderr.chars().take(1800).collect() });
    }
    match serde_json::from_str::<Value>(&stdout) {
        Ok(value) => {
            let compact = compact_screenshot(value);
            Ok(sanitize(compact))
        }
        Err(_) => Ok(Value::String(stdout.chars().take(4000).collect())),
    }
}

async fn run(app: AppHandle, client: reqwest::Client) {
    loop {
        let Some(config) = read_config(&app) else {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        };
        let poll = client.post(format!("{}/api/device/poll", config.server))
            .bearer_auth(&config.token)
            .json(&serde_json::json!({ "deviceId": config.device_id }))
            .send().await;
        let command = match poll {
            Ok(response) if response.status().is_success() => match response.json::<PollResponse>().await {
                Ok(body) => body.command,
                Err(_) => None,
            },
            _ => {
                tokio::time::sleep(Duration::from_secs(2)).await;
                continue;
            }
        };
        let Some(command) = command else {
            tokio::time::sleep(Duration::from_millis(350)).await;
            continue;
        };
        let outcome = run_tool(command.tool.clone(), command.args.clone()).await;
        let body = match outcome {
            Ok(result) => serde_json::json!({ "id": command.id, "ok": true, "result": result }),
            Err(error) => serde_json::json!({ "id": command.id, "ok": false, "error": error }),
        };
        let _ = client.post(format!("{}/api/device/result", config.server))
            .bearer_auth(&config.token)
            .json(&body)
            .send().await;
    }
}

/// Starts one background task; it waits for `device.json` and re-reads it, so pairing works without a restart.
pub fn spawn(app: AppHandle) {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build();
    let Ok(client) = client else { return };
    tauri::async_runtime::spawn(run(app, client));
}


#[derive(Serialize)]
pub struct PairResult {
    #[serde(rename = "deviceId")]
    device_id: String,
    name: String,
    platform: String,
}

#[derive(Deserialize)]
struct PairResponse {
    #[serde(rename = "deviceId")]
    device_id: String,
    token: String,
    name: String,
    platform: String,
}

/// Pair this Mac through the Server settings page in Zugoid for Mac: the page asks for a one-use
/// code, then hands it here with the Server's own origin. Writes `device.json` for the poll loop.
#[tauri::command]
pub async fn device_pair(app: AppHandle, webview: Webview, server: String, code: String) -> Result<PairResult, String> {
    if webview.label() != "main" && !webview.label().starts_with("server-") {
        return Err("Only a Server's page can pair this Mac.".into());
    }
    let page = webview.url().map_err(|error| error.to_string())?;
    let given = Url::parse(&server).map_err(|_| "This is not a Server address.".to_string())?;
    let local = matches!(given.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let valid = given.scheme() == "https" || (given.scheme() == "http" && local);
    if !valid || given.origin() != page.origin() {
        return Err("A Server can only pair its own address.".into());
    }
    let base = given.origin().ascii_serialization();
    let client = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().map_err(|error| error.to_string())?;
    let response = client.post(format!("{base}/api/device/pair"))
        .json(&serde_json::json!({ "code": code, "platform": "macos" }))
        .send().await.map_err(|error| format!("Could not reach this Server: {error}"))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let message = serde_json::from_str::<Value>(&body).ok()
            .and_then(|value| value.pointer("/error/message").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| "Pairing did not work. Ask for a new code.".to_string());
        return Err(message);
    }
    let paired: PairResponse = serde_json::from_str(&body).map_err(|_| "The Server answered with no device token.".to_string())?;
    let path = config_path(&app).ok_or_else(|| "Zugoid has no data folder for this Mac.".to_string())?;
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir).map_err(|error| error.to_string())?; }
    let config = serde_json::json!({ "server": base, "deviceId": paired.device_id, "token": paired.token });
    let bytes = serde_json::to_vec_pretty(&config).map_err(|error| error.to_string())?;
    std::fs::write(&path, bytes).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(PairResult { device_id: paired.device_id, name: paired.name, platform: paired.platform })
}
