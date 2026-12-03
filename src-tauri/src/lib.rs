mod history;
mod receipts;

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use history::History;

const STATE_FILE: &str = "state.json";

/// Paths written by `export_pdf` or picked for import during this session.
/// Only these (and PDFs recorded in the invoice history) can be read, opened or
/// revealed, so the webview cannot reach arbitrary files.
#[derive(Default)]
struct SessionFiles(Mutex<HashSet<PathBuf>>);

/// A file in the app's data folder, which is created if needed.
fn app_data_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Could not find the app data folder: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir.join(name))
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    app_data_file(app, STATE_FILE)
}

/// Returns the saved business profile, settings, clients and current draft, if any.
#[tauri::command]
fn load_state(app: AppHandle) -> Result<Option<String>, String> {
    let path = state_path(&app)?;
    let json = match fs::read_to_string(&path) {
        Ok(json) => json,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    if serde_json::from_str::<serde_json::Value>(&json).is_ok() {
        return Ok(Some(json));
    }
    // Keep an unreadable file aside instead of overwriting it on the next save.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    let backup = path.with_file_name(format!("state.unreadable-{stamp}.json"));
    fs::rename(&path, &backup).map_err(|e| format!("Could not set aside {}: {e}", path.display()))?;
    Err(format!(
        "The saved data was unreadable, so it was moved to {} and the app started fresh",
        backup.display()
    ))
}

/// Saves app state atomically: write a temp file, then rename over the old one.
#[tauri::command]
fn save_state(app: AppHandle, json: String) -> Result<(), String> {
    serde_json::from_str::<serde_json::Value>(&json).map_err(|e| format!("Refusing to save invalid JSON: {e}"))?;
    let path = state_path(&app)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Could not replace {}: {e}", path.display()))
}

/// Receives the PDF as a raw byte body, asks where to save it, and writes it.
/// Returns the saved path, or `None` when the dialog is cancelled.
#[tauri::command]
async fn export_pdf(
    app: AppHandle,
    exported: State<'_, SessionFiles>,
    request: Request<'_>,
) -> Result<Option<String>, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the PDF as raw bytes".into());
    };
    if !bytes.starts_with(b"%PDF-") {
        return Err("The data received is not a PDF".into());
    }
    let file_name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .filter(|name| !name.is_empty())
        .unwrap_or("invoice.pdf")
        .to_string();

    let mut dialog = app
        .dialog()
        .file()
        .set_title("Export invoice as PDF")
        .set_file_name(&file_name)
        .add_filter("PDF document", &["pdf"]);
    if let Ok(documents) = app.path().document_dir() {
        dialog = dialog.set_directory(documents);
    }

    // The dialog blocks until the user picks a location, so keep it off the async workers.
    let choice = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| format!("The save dialog failed: {e}"))?;
    let Some(choice) = choice else {
        return Ok(None);
    };

    let mut path = choice
        .into_path()
        .map_err(|e| format!("Unsupported save location: {e}"))?;
    let has_pdf_extension = path
        .extension()
        .map(|ext| ext.eq_ignore_ascii_case("pdf"))
        .unwrap_or(false);
    if !has_pdf_extension {
        path.set_extension("pdf");
    }

    fs::write(&path, bytes).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    exported.0.lock().unwrap().insert(path.clone());
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Largest PDF accepted for import. Invoices are far smaller; this just keeps a
/// wrong pick (a scanned book, say) from being read into memory.
const MAX_IMPORT_BYTES: u64 = 50 * 1024 * 1024;

/// Asks for invoice PDFs to import and returns their paths, which `read_picked_pdf`
/// may then read. An empty list means the dialog was cancelled.
#[tauri::command]
async fn choose_invoice_pdfs(app: AppHandle, files: State<'_, SessionFiles>) -> Result<Vec<String>, String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Import invoices")
        .add_filter("PDF document", &["pdf"]);
    if let Ok(documents) = app.path().document_dir() {
        dialog = dialog.set_directory(documents);
    }
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_files())
        .await
        .map_err(|e| format!("The file dialog failed: {e}"))?;
    let mut paths = Vec::new();
    for choice in picked.unwrap_or_default() {
        if let Ok(path) = choice.into_path() {
            paths.push(path.to_string_lossy().into_owned());
            files.0.lock().unwrap().insert(path);
        }
    }
    Ok(paths)
}

/// Returns a PDF picked for import as raw bytes.
#[tauri::command]
fn read_picked_pdf(files: State<'_, SessionFiles>, path: String) -> Result<tauri::ipc::Response, String> {
    let path = PathBuf::from(path);
    if !files.0.lock().unwrap().contains(&path) {
        return Err("Only files picked for import can be read".into());
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let size = fs::metadata(&path).map_err(|e| format!("Could not read {name}: {e}"))?.len();
    if size > MAX_IMPORT_BYTES {
        return Err(format!("{name} is too large to be an invoice"));
    }
    let bytes = fs::read(&path).map_err(|e| format!("Could not read {name}: {e}"))?;
    // The header may follow a few stray bytes, but must be within the first 1 KB.
    if !bytes[..bytes.len().min(1024)].windows(5).any(|w| w == b"%PDF-") {
        return Err(format!("{name} isn't a PDF"));
    }
    Ok(tauri::ipc::Response::new(bytes))
}

/// Only PDFs this app exported or imported (this session, or recorded in the
/// invoice history) can be opened, so the webview can't ask the OS to open anything else.
fn exported_path(
    app: &AppHandle,
    exported: &State<'_, SessionFiles>,
    history: &State<'_, History>,
    path: &str,
) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    let allowed = exported.0.lock().unwrap().contains(&path) || history::has_file(app, history, &path);
    if !allowed {
        return Err("Only invoices exported from this app can be opened".into());
    }
    if !path.is_file() {
        return Err(format!("{} has been moved or deleted", path.display()));
    }
    Ok(path)
}

/// Opens an exported PDF in the default viewer.
#[tauri::command]
fn open_exported(
    app: AppHandle,
    exported: State<'_, SessionFiles>,
    history: State<'_, History>,
    path: String,
) -> Result<(), String> {
    let path = exported_path(&app, &exported, &history, &path)?;
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
}

/// Shows an exported PDF in Finder / File Explorer.
#[tauri::command]
fn reveal_exported(
    app: AppHandle,
    exported: State<'_, SessionFiles>,
    history: State<'_, History>,
    path: String,
) -> Result<(), String> {
    let path = exported_path(&app, &exported, &history, &path)?;
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(SessionFiles::default())
        .manage(History::default())
        .invoke_handler(tauri::generate_handler![
            load_state,
            save_state,
            export_pdf,
            open_exported,
            reveal_exported,
            choose_invoice_pdfs,
            read_picked_pdf,
            history::record_invoice,
            history::list_past_invoices,
            history::get_past_invoice,
            history::set_invoice_paid,
            history::delete_past_invoice,
            receipts::add_receipt,
            receipts::list_receipts,
            receipts::read_receipt,
            receipts::open_receipt,
            receipts::reveal_receipt,
            receipts::delete_receipt
        ])
        .run(tauri::generate_context!())
        .expect("error while running the invoice generator");
}
