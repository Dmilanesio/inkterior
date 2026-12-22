#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Draftlight Tauri shell. Replicates the Electron main process
// (desktop/main.js) semantics exactly: same app-data files
// (documents.json, recovery.json under %APPDATA%\Draftlight), same
// allowed-paths security model, same atomic writes, same close
// handshake and download-result events. The renderer talks to the
// same window.DraftlightDesktop API via src/tauri-bridge.js.

use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

struct Inner {
    current_path: Option<PathBuf>,
    allowed_paths: HashSet<PathBuf>,
    allow_close: bool,
    close_pending: bool,
    close_request_id: u64,
}

struct AppState(Mutex<Inner>);

fn user_data_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = std::env::var("DRAFTLIGHT_USERDATA") {
        return PathBuf::from(dir);
    }
    // identifier "Draftlight" makes app_data_dir %APPDATA%\Draftlight,
    // the same folder the Electron build used.
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn metadata_path(app: &AppHandle) -> PathBuf {
    user_data_dir(app).join("documents.json")
}

fn recovery_path(app: &AppHandle) -> PathBuf {
    user_data_dir(app).join("recovery.json")
}

fn resolve(path: &Path) -> PathBuf {
    // Lexical normalization matching Node path.resolve for the paths we
    // handle (already absolute in practice).
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    }
}

fn mtime_ms(path: &Path) -> Option<f64> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let duration = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(duration.as_secs_f64() * 1000.0)
}

fn atomic_write(file_path: &Path, contents: &str) -> Result<f64, String> {
    let directory = file_path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let basename = file_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "draftlight".to_string());
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp_path = directory.join(format!(
        ".{}.{}.{}.tmp",
        basename,
        std::process::id(),
        unique
    ));
    let write_result = (|| -> Result<(), String> {
        let mut handle = fs::File::create(&temp_path).map_err(|e| e.to_string())?;
        handle
            .write_all(contents.as_bytes())
            .map_err(|e| e.to_string())?;
        handle.sync_all().map_err(|e| e.to_string())?;
        drop(handle);
        fs::rename(&temp_path, file_path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_result?;
    Ok(mtime_ms(file_path).unwrap_or(0.0))
}

fn read_json(file_path: &Path) -> Result<Option<Value>, String> {
    match fs::read_to_string(file_path) {
        Ok(contents) => {
            let value: Value = serde_json::from_str(&contents).map_err(|e| e.to_string())?;
            Ok(Some(value))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn write_json(file_path: &Path, value: &Value) -> Result<f64, String> {
    let contents = format!("{}\n", serde_json::to_string_pretty(value).unwrap());
    atomic_write(file_path, &contents)
}

fn read_metadata(app: &AppHandle) -> Value {
    let fallback = json!({ "lastFile": null, "recents": [], "legacyMigrationDone": false });
    let value = read_json(&metadata_path(app))
        .ok()
        .flatten()
        .unwrap_or(fallback);
    let last_file = value
        .get("lastFile")
        .and_then(|v| v.as_str())
        .map(|s| Value::String(s.to_string()))
        .unwrap_or(Value::Null);
    let recents: Vec<Value> = value
        .get("recents")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|entry| entry.get("path").and_then(|p| p.as_str()).is_some())
                .take(8)
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let legacy = value
        .get("legacyMigrationDone")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    json!({ "lastFile": last_file, "recents": recents, "legacyMigrationDone": legacy })
}

fn recent_status(metadata: &Value) -> Vec<Value> {
    metadata["recents"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|entry| {
            let path_str = entry["path"].as_str().unwrap_or("");
            let path = Path::new(path_str);
            let exists = path.is_file();
            json!({
                "path": path_str,
                "name": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "exists": exists,
                "mtimeMs": if exists { json!(mtime_ms(path)) } else { Value::Null }
            })
        })
        .collect()
}

fn update_current_metadata(app: &AppHandle, file_path: Option<&Path>) -> Value {
    let mut metadata = read_metadata(app);
    metadata["lastFile"] = match file_path {
        Some(p) => json!(p.to_string_lossy()),
        None => Value::Null,
    };
    if let Some(p) = file_path {
        let resolved = resolve(p);
        let mut recents: Vec<Value> = vec![json!({
            "path": resolved.to_string_lossy(),
            "lastOpened": iso_now()
        })];
        for entry in metadata["recents"].as_array().cloned().unwrap_or_default() {
            if let Some(existing) = entry["path"].as_str() {
                if resolve(Path::new(existing)) != resolved {
                    recents.push(entry);
                }
            }
        }
        recents.truncate(8);
        metadata["recents"] = json!(recents);
    }
    let _ = write_json(&metadata_path(app), &metadata);
    metadata
}

fn iso_now() -> String {
    // Seconds since epoch formatted loosely; only used as lastOpened.
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}

fn path_allowed(app: &AppHandle, inner: &Inner, candidate: &Path) -> bool {
    let resolved = resolve(candidate);
    if inner.allowed_paths.contains(&resolved) {
        return true;
    }
    if let Some(current) = &inner.current_path {
        if resolve(current) == resolved {
            return true;
        }
    }
    let metadata = read_metadata(app);
    if let Some(last) = metadata["lastFile"].as_str() {
        if resolve(Path::new(last)) == resolved {
            return true;
        }
    }
    metadata["recents"]
        .as_array()
        .map(|arr| {
            arr.iter().any(|entry| {
                entry["path"]
                    .as_str()
                    .map(|p| resolve(Path::new(p)) == resolved)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

#[tauri::command]
fn get_startup_state(app: AppHandle, state: State<AppState>) -> Result<Value, String> {
    let metadata = read_metadata(&app);
    let recents = recent_status(&metadata);
    let mut inner = state.0.lock().unwrap();
    for entry in &recents {
        if entry["exists"].as_bool() == Some(true) {
            if let Some(p) = entry["path"].as_str() {
                inner.allowed_paths.insert(resolve(Path::new(p)));
            }
        }
    }

    let mut last_file = Value::Null;
    if let Some(last) = metadata["lastFile"].as_str() {
        let file_path = resolve(Path::new(last));
        inner.allowed_paths.insert(file_path.clone());
        last_file = match fs::read_to_string(&file_path) {
            Ok(contents) => json!({
                "path": file_path.to_string_lossy(),
                "name": file_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "exists": true,
                "mtimeMs": mtime_ms(&file_path),
                "contents": contents
            }),
            Err(_) => json!({
                "path": file_path.to_string_lossy(),
                "name": file_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "exists": false,
                "mtimeMs": null,
                "contents": null
            }),
        };
    }

    let mut recovery = Value::Null;
    let mut recovery_error = Value::Null;
    match read_json(&recovery_path(&app)) {
        Ok(Some(mut value)) => {
            let valid = value
                .get("project")
                .and_then(|p| p.get("blocks"))
                .map(|b| b.is_array())
                .unwrap_or(false);
            if !valid {
                recovery_error = json!("Recovery snapshot does not contain a valid project");
            } else {
                if let Some(fp) = value["filePath"].as_str().map(|s| s.to_string()) {
                    let file_path = resolve(Path::new(&fp));
                    inner.allowed_paths.insert(file_path.clone());
                    let exists = file_path.is_file();
                    value["filePath"] = json!(file_path.to_string_lossy());
                    value["fileExists"] = json!(exists);
                    value["fileMtimeMs"] = if exists {
                        json!(mtime_ms(&file_path))
                    } else {
                        Value::Null
                    };
                } else {
                    value["filePath"] = Value::Null;
                    value["fileExists"] = json!(false);
                    value["fileMtimeMs"] = Value::Null;
                }
                recovery = value;
            }
        }
        Ok(None) => {}
        Err(e) => {
            recovery_error = json!(e);
        }
    }

    Ok(json!({
        "lastFile": last_file,
        "recents": recents,
        "recovery": recovery,
        "recoveryError": recovery_error,
        "legacyMigrationDone": metadata["legacyMigrationDone"]
    }))
}

fn open_document(
    app: &AppHandle,
    state: &State<AppState>,
    requested: Option<String>,
) -> Result<Value, String> {
    let mut file_path: Option<PathBuf> = requested.map(|p| resolve(Path::new(&p)));
    if let Some(path) = &file_path {
        let inner = state.0.lock().unwrap();
        if !path_allowed(app, &inner, path) {
            return Err("This file is not in Inkterior's recent documents".to_string());
        }
    }
    if file_path.is_none() {
        if let Ok(test_path) = std::env::var("DRAFTLIGHT_TEST_OPEN_PATH") {
            file_path = Some(resolve(Path::new(&test_path)));
        }
    }
    if file_path.is_none() {
        let window = app.get_webview_window("main");
        let mut builder = app
            .dialog()
            .file()
            .set_title("Open Inkterior document")
            .add_filter(
                "Inkterior and screenplay files",
                &["inkterior", "draftlight", "json", "fdx", "fountain", "txt"],
            )
            .add_filter("All files", &["*"]);
        if let Ok(downloads) = app.path().download_dir() {
            builder = builder.set_directory(downloads);
        }
        if let Some(window) = &window {
            builder = builder.set_parent(window);
        }
        match builder.blocking_pick_file() {
            Some(picked) => {
                file_path = picked.into_path().ok().map(|p| resolve(&p));
            }
            None => return Ok(json!({ "canceled": true })),
        }
    }
    let file_path = file_path.ok_or("No file selected")?;
    let contents = fs::read_to_string(&file_path).map_err(|e| e.to_string())?;
    {
        let mut inner = state.0.lock().unwrap();
        inner.allowed_paths.insert(file_path.clone());
    }
    Ok(json!({
        "ok": true,
        "path": file_path.to_string_lossy(),
        "fileName": file_path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "contents": contents,
        "mtimeMs": mtime_ms(&file_path)
    }))
}

#[tauri::command]
async fn open_file(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    open_document(&app, &state, None)
}

#[tauri::command]
fn open_recent(app: AppHandle, state: State<AppState>, file_path: String) -> Result<Value, String> {
    open_document(&app, &state, Some(file_path))
}

#[tauri::command]
fn set_current_document(
    app: AppHandle,
    state: State<AppState>,
    file_path: Option<String>,
) -> Result<Value, String> {
    if let Some(fp) = file_path {
        let resolved = resolve(Path::new(&fp));
        {
            let inner = state.0.lock().unwrap();
            if !path_allowed(&app, &inner, &resolved) {
                return Err("The document path was not opened or recorded by Inkterior".to_string());
            }
        }
        {
            let mut inner = state.0.lock().unwrap();
            inner.current_path = Some(resolved.clone());
            inner.allowed_paths.insert(resolved.clone());
        }
        let metadata = update_current_metadata(&app, Some(&resolved));
        Ok(json!({
            "ok": true,
            "path": resolved.to_string_lossy(),
            "recents": recent_status(&metadata)
        }))
    } else {
        {
            let mut inner = state.0.lock().unwrap();
            inner.current_path = None;
        }
        let metadata = update_current_metadata(&app, None);
        Ok(json!({
            "ok": true,
            "path": null,
            "recents": recent_status(&metadata)
        }))
    }
}

#[tauri::command]
async fn save_document(
    app: AppHandle,
    state: State<'_, AppState>,
    contents: String,
    options: Option<Value>,
) -> Result<Value, String> {
    if contents.len() > 50 * 1024 * 1024 {
        return Err("Invalid document contents".to_string());
    }
    let project: Value =
        serde_json::from_str(&contents).map_err(|_| "Invalid Inkterior project".to_string())?;
    if !project.get("blocks").map(|b| b.is_array()).unwrap_or(false) {
        return Err("Invalid Inkterior project".to_string());
    }

    let save_as = options
        .as_ref()
        .and_then(|o| o.get("saveAs"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut target: Option<PathBuf> = if save_as {
        None
    } else {
        state.0.lock().unwrap().current_path.clone()
    };
    if target.is_none() {
        if let Ok(test_path) = std::env::var("DRAFTLIGHT_TEST_SAVE_PATH") {
            target = Some(resolve(Path::new(&test_path)));
        }
    }
    if target.is_none() {
        let suggested = options
            .as_ref()
            .and_then(|o| o.get("suggestedName"))
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled Screenplay.inkterior")
            .chars()
            .map(|c| {
                if "<>:\"/\\|?*".contains(c) || (c as u32) < 0x20 {
                    '-'
                } else {
                    c
                }
            })
            .collect::<String>();
        let current = state.0.lock().unwrap().current_path.clone();
        let window = app.get_webview_window("main");
        let mut builder = app
            .dialog()
            .file()
            .set_title("Save Inkterior document")
            .add_filter("Inkterior document", &["inkterior", "draftlight"]);
        if let Some(current_path) = &current {
            if let Some(parent) = current_path.parent() {
                builder = builder.set_directory(parent.to_path_buf());
            }
            if let Some(name) = current_path.file_name() {
                builder = builder.set_file_name(name.to_string_lossy());
            }
        } else {
            if let Ok(downloads) = app.path().download_dir() {
                builder = builder.set_directory(downloads);
            }
            builder = builder.set_file_name(&suggested);
        }
        if let Some(window) = &window {
            builder = builder.set_parent(window);
        }
        match builder.blocking_save_file() {
            Some(picked) => {
                target = picked.into_path().ok().map(|p| resolve(&p));
            }
            None => return Ok(json!({ "canceled": true })),
        }
    }
    let mut target = target.ok_or("No save path")?;
    if target.extension().is_none() {
        target.set_extension("inkterior");
    }
    let mtime = atomic_write(&target, &contents)?;
    {
        let mut inner = state.0.lock().unwrap();
        inner.current_path = Some(target.clone());
        inner.allowed_paths.insert(target.clone());
    }
    let metadata = update_current_metadata(&app, Some(&target));
    Ok(json!({
        "ok": true,
        "path": target.to_string_lossy(),
        "fileName": target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "mtimeMs": mtime,
        "recents": recent_status(&metadata)
    }))
}

#[tauri::command]
fn list_recent(app: AppHandle) -> Vec<Value> {
    recent_status(&read_metadata(&app))
}

#[tauri::command]
fn write_recovery(
    app: AppHandle,
    state: State<AppState>,
    mut snapshot: Value,
    options: Option<Value>,
) -> Result<Value, String> {
    let valid = snapshot
        .get("project")
        .and_then(|p| p.get("blocks"))
        .map(|b| b.is_array())
        .unwrap_or(false);
    if !valid {
        return Err("Invalid recovery project".to_string());
    }
    if !snapshot["filePath"].is_null() && !snapshot["filePath"].is_string() {
        return Err("Invalid recovery file path".to_string());
    }
    if let Some(fp) = snapshot["filePath"].as_str().map(|s| s.to_string()) {
        let resolved = resolve(Path::new(&fp));
        {
            let inner = state.0.lock().unwrap();
            if !path_allowed(&app, &inner, &resolved) {
                return Err("Recovery path is not a current or recent document".to_string());
            }
        }
        snapshot["filePath"] = json!(resolved.to_string_lossy());
        state.0.lock().unwrap().allowed_paths.insert(resolved);
    }

    let preserve = options
        .as_ref()
        .and_then(|o| o.get("preserveExisting"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut conflict_path: Option<PathBuf> = None;
    if preserve {
        if let Ok(existing) = fs::read_to_string(recovery_path(&app)) {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let path = user_data_dir(&app).join(format!("recovery-conflict-{}.json", unique));
            atomic_write(&path, &existing)?;
            conflict_path = Some(path);
        }
    }
    write_json(&recovery_path(&app), &snapshot)?;
    if preserve {
        let mut metadata = read_metadata(&app);
        if metadata["legacyMigrationDone"].as_bool() != Some(true) {
            metadata["legacyMigrationDone"] = json!(true);
            let _ = write_json(&metadata_path(&app), &metadata);
        }
    }
    Ok(json!({
        "ok": true,
        "conflictPath": conflict_path.map(|p| p.to_string_lossy().to_string())
    }))
}

#[tauri::command]
fn clear_recovery(app: AppHandle) -> Result<Value, String> {
    match fs::remove_file(recovery_path(&app)) {
        Ok(()) => Ok(json!({ "ok": true })),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({ "ok": true })),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn close_response(app: AppHandle, state: State<AppState>, request_id: u64, decision: String) {
    let should_close = {
        let mut inner = state.0.lock().unwrap();
        if request_id != inner.close_request_id {
            return;
        }
        if decision == "close" {
            inner.allow_close = true;
            inner.close_pending = false;
            true
        } else {
            inner.close_pending = false;
            false
        }
    };
    if should_close {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.close();
        }
    }
}

fn filters_for_filename(filename: &str) -> (&'static str, &'static [&'static str]) {
    let lower = filename.to_lowercase();
    if lower.ends_with(".pdf") {
        ("PDF document", &["pdf"])
    } else if lower.ends_with(".fdx") {
        ("Final Draft script", &["fdx"])
    } else if lower.ends_with(".fountain") {
        ("Fountain script", &["fountain"])
    } else if lower.ends_with(".inkterior") || lower.ends_with(".draftlight") {
        ("Inkterior document", &["inkterior", "draftlight"])
    } else {
        ("All files", &["*"])
    }
}

fn unique_save_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let parent = path.parent().unwrap_or(Path::new("."));
    for index in 2.. {
        let candidate = parent.join(format!("{} ({}){}", stem, index, ext));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut values = [255u8; 256];
    for (i, &c) in TABLE.iter().enumerate() {
        values[c as usize] = i as u8;
    }
    let bytes: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        if chunk.len() < 2 {
            return Err("Invalid base64".to_string());
        }
        let mut acc: u32 = 0;
        let mut count = 0;
        for &b in chunk {
            if b == b'=' {
                break;
            }
            let v = values[b as usize];
            if v == 255 {
                return Err("Invalid base64".to_string());
            }
            acc = (acc << 6) | v as u32;
            count += 1;
        }
        match count {
            4 => {
                out.push((acc >> 16) as u8);
                out.push((acc >> 8) as u8);
                out.push(acc as u8);
            }
            3 => {
                acc <<= 6;
                out.push((acc >> 16) as u8);
                out.push((acc >> 8) as u8);
            }
            2 => {
                acc <<= 12;
                out.push((acc >> 16) as u8);
            }
            _ => return Err("Invalid base64".to_string()),
        }
    }
    Ok(out)
}

#[tauri::command]
async fn export_file(
    app: AppHandle,
    filename: String,
    contents_base64: String,
) -> Result<Value, String> {
    let emit_result = |state_name: &str, name: &str, error: Option<String>| {
        let mut payload = json!({ "state": state_name, "filename": name });
        if let Some(e) = error {
            payload["error"] = json!(e);
        }
        let _ = app.emit("draftlight-download-result", payload);
    };

    let bytes = match base64_decode(&contents_base64) {
        Ok(b) => b,
        Err(e) => {
            emit_result("interrupted", &filename, Some(e.clone()));
            return Err(e);
        }
    };

    let save_path: Option<PathBuf> = if let Ok(dir) = std::env::var("DRAFTLIGHT_DOWNLOAD_DIR") {
        let directory = resolve(Path::new(&dir));
        let _ = fs::create_dir_all(&directory);
        Some(unique_save_path(&directory.join(&filename)))
    } else {
        let (filter_name, extensions) = filters_for_filename(&filename);
        let window = app.get_webview_window("main");
        let mut builder = app
            .dialog()
            .file()
            .set_title("Export Inkterior file")
            .add_filter(filter_name, extensions)
            .set_file_name(&filename);
        if let Ok(downloads) = app.path().download_dir() {
            builder = builder.set_directory(downloads);
        }
        if let Some(window) = &window {
            builder = builder.set_parent(window);
        }
        match builder.blocking_save_file() {
            Some(picked) => picked.into_path().ok(),
            None => None,
        }
    };

    let save_path = match save_path {
        Some(p) => p,
        None => {
            emit_result("cancelled", &filename, None);
            return Ok(json!({ "canceled": true }));
        }
    };

    match fs::write(&save_path, &bytes) {
        Ok(()) => {
            let name = save_path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| filename.clone());
            emit_result("completed", &name, None);
            Ok(json!({ "ok": true, "path": save_path.to_string_lossy() }))
        }
        Err(e) => {
            emit_result("interrupted", &filename, Some(e.to_string()));
            Err(e.to_string())
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState(Mutex::new(Inner {
            current_path: None,
            allowed_paths: HashSet::new(),
            allow_close: false,
            close_pending: false,
            close_request_id: 0,
        })))
        .invoke_handler(tauri::generate_handler![
            get_startup_state,
            open_file,
            open_recent,
            set_current_document,
            save_document,
            list_recent,
            write_recovery,
            clear_recovery,
            close_response,
            export_file
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let request_id = {
                    let mut inner = state.0.lock().unwrap();
                    if inner.allow_close {
                        return;
                    }
                    api.prevent_close();
                    if inner.close_pending {
                        return;
                    }
                    inner.close_pending = true;
                    inner.close_request_id += 1;
                    inner.close_request_id
                };
                let _ = window.emit(
                    "draftlight-close-requested",
                    json!({ "requestID": request_id }),
                );
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Inkterior");
}
