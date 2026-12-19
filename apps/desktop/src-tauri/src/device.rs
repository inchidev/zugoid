//! A paired computer: the app polls its Server for `computer_use` commands and runs them through
//! the cua-driver installed beside Zugoid (or in the app bundle), reporting the result back.
//! Config lives in `device.json` in the app's data folder: { "server", "deviceId", "token" }.

use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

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
            let beside = dir.join("cua-driver");
            if beside.is_file() {
                return Some(beside);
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

/// Drop large base64 screenshots from a driver result for now; the Run ledger stays small.
fn sanitize(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            let mut omitted = false;
            for (key, item) in map {
                if key.ends_with("_png_b64") || key.ends_with("_jpeg_b64") || key == "screenshot_png_b64" || key == "screenshot_jpeg_b64" {
                    omitted = true;
                    continue;
                }
                out.insert(key, sanitize(item));
            }
            if omitted {
                out.insert("screenshot_omitted".into(), Value::Bool(true));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(sanitize).collect()),
        other => other,
    }
}

async fn run_tool(tool: String, args: Value) -> Result<Value, String> {
    let driver = driver_path().ok_or_else(|| "cua-driver is not installed on this Mac".to_string())?;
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
        Ok(value) => Ok(sanitize(value)),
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
