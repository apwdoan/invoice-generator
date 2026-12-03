//! Payment receipts attached to past invoices: screenshots, photos, PDFs and
//! documents. Each one is copied into a `receipts` folder beside `invoices.db`,
//! named `<id>-<name it was attached as>`, and listed in the `receipts` table, so
//! it stays with the invoice even if the original is moved or deleted.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, State};

use crate::app_data_file;
use crate::history::{with_conn, with_db, History};

const RECEIPTS_DIR: &str = "receipts";

/// Larger than any screenshot or document receipt, small enough to keep the history folder sensible.
const MAX_RECEIPT_BYTES: usize = 25 * 1024 * 1024;

/// What a receipt can be, by extension. Receipts are opened with the system's default app,
/// so anything else (executables and scripts above all) is refused.
/// Keep in step with RECEIPT_TYPES in src/lib/receipts.ts.
const RECEIPT_TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("bmp", "image/bmp"),
    ("heic", "image/heic"),
    ("heif", "image/heif"),
    ("tif", "image/tiff"),
    ("tiff", "image/tiff"),
    ("pdf", "application/pdf"),
    ("doc", "application/msword"),
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("odt", "application/vnd.oasis.opendocument.text"),
    ("rtf", "application/rtf"),
    ("txt", "text/plain"),
    ("csv", "text/csv"),
    ("xls", "application/vnd.ms-excel"),
    ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ("ods", "application/vnd.oasis.opendocument.spreadsheet"),
    ("eml", "message/rfc822"),
    ("msg", "application/vnd.ms-outlook"),
];

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    id: i64,
    invoice_id: i64,
    file_name: String,
    kind: String,
    size: i64,
    added_at: String,
}

const COLUMNS: &str = "id, invoice_id, file_name, kind, size, added_at";

fn receipt(row: &Row) -> rusqlite::Result<Receipt> {
    Ok(Receipt {
        id: row.get(0)?,
        invoice_id: row.get(1)?,
        file_name: row.get(2)?,
        kind: row.get(3)?,
        size: row.get(4)?,
        added_at: row.get(5)?,
    })
}

/// The folder receipts are copied into, created if needed.
pub fn receipts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_file(app, RECEIPTS_DIR)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// The last part of a path, whichever separator it uses.
fn base_name(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name).trim()
}

fn kind_for(name: &str) -> Option<&'static str> {
    let ext = Path::new(base_name(name)).extension()?.to_str()?.to_ascii_lowercase();
    RECEIPT_TYPES.iter().find(|(e, _)| *e == ext).map(|(_, kind)| *kind)
}

/// A file name that works on every system: no folders or reserved characters, no
/// trailing dots or spaces (which Windows drops), and a stem of at most 80 characters.
fn safe_file_name(name: &str) -> String {
    let cleaned: String = base_name(name)
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    let path = Path::new(&cleaned);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let stem: String = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .chars()
        .take(80)
        .collect::<String>()
        .trim_end_matches(['.', ' '])
        .to_string();
    let stem = if stem.is_empty() { "receipt".to_string() } else { stem };
    if ext.is_empty() { stem } else { format!("{stem}.{ext}") }
}

/// Undoes encodeURIComponent, which carries the file name in a header (headers must be ASCII).
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((hi * 16 + lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Copies a receipt into the folder and records it against an invoice.
fn store_receipt(conn: &Connection, dir: &Path, invoice_id: i64, name: &str, bytes: &[u8]) -> Result<Receipt, String> {
    let file_name = base_name(name).to_string();
    let kind = kind_for(&file_name)
        .ok_or_else(|| format!("{file_name} can't be attached: receipts can be pictures, PDFs, or Word, Excel, text or email files"))?;
    if bytes.is_empty() {
        return Err(format!("{file_name} is empty"));
    }
    if bytes.len() > MAX_RECEIPT_BYTES {
        return Err(format!("{file_name} is larger than 25 MB"));
    }
    let db = |e: rusqlite::Error| format!("The receipt could not be saved: {e}");
    let exists: bool = conn
        .query_row("SELECT EXISTS (SELECT 1 FROM invoices WHERE id = ?1)", [invoice_id], |r| r.get(0))
        .map_err(db)?;
    if !exists {
        return Err("That invoice is no longer in the history".into());
    }
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;

    // The row comes first so its id can name the file; nothing is kept unless both are saved.
    let tx = conn.unchecked_transaction().map_err(db)?;
    tx.execute(
        "INSERT INTO receipts (invoice_id, file_name, stored_name, kind, size, added_at)
         VALUES (?1, ?2, '', ?3, ?4, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))",
        params![invoice_id, file_name, kind, bytes.len() as i64],
    )
    .map_err(db)?;
    let id = tx.last_insert_rowid();
    let stored = format!("{id}-{}", safe_file_name(&file_name));
    let path = dir.join(&stored);
    let tmp = dir.join(format!("{stored}.part"));
    fs::write(&tmp, bytes)
        .and_then(|_| fs::rename(&tmp, &path))
        .map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Could not save {file_name}: {e}")
        })?;
    let saved = tx
        .execute("UPDATE receipts SET stored_name = ?2 WHERE id = ?1", params![id, stored])
        .and_then(|_| tx.commit());
    if let Err(e) = saved {
        let _ = fs::remove_file(&path);
        return Err(db(e));
    }
    conn.query_row(&format!("SELECT {COLUMNS} FROM receipts WHERE id = ?1"), [id], receipt)
        .map_err(db)
}

fn list(conn: &Connection, invoice_id: i64) -> rusqlite::Result<Vec<Receipt>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM receipts WHERE invoice_id = ?1 ORDER BY id"))?;
    let rows = stmt.query_map([invoice_id], receipt)?;
    rows.collect()
}

/// Where a receipt's copy is. The stored name was made by `store_receipt`, but is
/// checked again so a hand-edited database can't point outside the folder.
fn stored_path(conn: &Connection, dir: &Path, id: i64) -> Result<PathBuf, String> {
    let stored: Option<String> = conn
        .query_row("SELECT stored_name FROM receipts WHERE id = ?1", [id], |r| r.get(0))
        .optional()
        .map_err(|e| format!("The receipt could not be found: {e}"))?;
    let stored = stored.ok_or("That receipt is no longer attached")?;
    if stored.is_empty() || stored.contains(['/', '\\']) || stored.starts_with('.') {
        return Err("That receipt's file name isn't valid".into());
    }
    let path = dir.join(stored);
    if !path.is_file() {
        return Err(format!("{} is no longer in the receipts folder", path.display()));
    }
    Ok(path)
}

/// Removes a receipt and its copy.
fn remove(conn: &Connection, dir: &Path, id: i64) -> Result<(), String> {
    let path = stored_path(conn, dir, id).ok();
    conn.execute("DELETE FROM receipts WHERE id = ?1", [id])
        .map_err(|e| format!("The receipt could not be removed: {e}"))?;
    if let Some(path) = path {
        remove_file(&path)?;
    }
    Ok(())
}

fn remove_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(format!("Could not delete {}: {e}", path.display())),
        _ => Ok(()),
    }
}

/// Removes an invoice from the history along with its receipts and their copies.
pub fn delete_invoice_with_receipts(conn: &Connection, dir: &Path, invoice_id: i64) -> Result<(), String> {
    let stored: Vec<String> = conn
        .prepare("SELECT stored_name FROM receipts WHERE invoice_id = ?1")
        .and_then(|mut stmt| {
            let rows = stmt.query_map([invoice_id], |r| r.get(0))?;
            rows.collect()
        })
        .map_err(|e| format!("The invoice history could not be updated: {e}"))?;
    // The receipts' rows go with the invoice (ON DELETE CASCADE).
    conn.execute("DELETE FROM invoices WHERE id = ?1", [invoice_id])
        .map_err(|e| format!("The invoice history could not be updated: {e}"))?;
    for name in stored.iter().filter(|n| !n.is_empty() && !n.contains(['/', '\\'])) {
        let _ = remove_file(&dir.join(name));
    }
    Ok(())
}

/// Attaches a receipt, sent as raw bytes with the invoice's id and the file's
/// name (URI-encoded) in the `x-invoice-id` and `x-file-name` headers.
#[tauri::command]
pub async fn add_receipt(app: AppHandle, history: State<'_, History>, request: Request<'_>) -> Result<Receipt, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the receipt as raw bytes".into());
    };
    let header = |key: &str| request.headers().get(key).and_then(|v| v.to_str().ok()).unwrap_or("");
    let invoice_id: i64 = header("x-invoice-id").parse().map_err(|_| "Which invoice the receipt is for wasn't given")?;
    let name = percent_decode(header("x-file-name"));
    let dir = receipts_dir(&app)?;
    with_conn(&app, &history, |conn| store_receipt(conn, &dir, invoice_id, &name, bytes))
}

/// An invoice's receipts, in the order they were attached.
#[tauri::command]
pub fn list_receipts(app: AppHandle, history: State<'_, History>, invoice_id: i64) -> Result<Vec<Receipt>, String> {
    with_db(&app, &history, |conn| list(conn, invoice_id))
}

/// A receipt's contents, for showing pictures in the app.
#[tauri::command]
pub async fn read_receipt(app: AppHandle, history: State<'_, History>, id: i64) -> Result<Response, String> {
    let dir = receipts_dir(&app)?;
    let path = with_conn(&app, &history, |conn| stored_path(conn, &dir, id))?;
    let bytes = fs::read(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    Ok(Response::new(bytes))
}

/// Opens a receipt in the system's default app for its type.
#[tauri::command]
pub fn open_receipt(app: AppHandle, history: State<'_, History>, id: i64) -> Result<(), String> {
    let dir = receipts_dir(&app)?;
    let path = with_conn(&app, &history, |conn| stored_path(conn, &dir, id))?;
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
}

/// Shows a receipt's copy in Finder / File Explorer.
#[tauri::command]
pub fn reveal_receipt(app: AppHandle, history: State<'_, History>, id: i64) -> Result<(), String> {
    let dir = receipts_dir(&app)?;
    let path = with_conn(&app, &history, |conn| stored_path(conn, &dir, id))?;
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Detaches a receipt and deletes its copy. The original, wherever it was, is untouched.
#[tauri::command]
pub fn delete_receipt(app: AppHandle, history: State<'_, History>, id: i64) -> Result<(), String> {
    let dir = receipts_dir(&app)?;
    with_conn(&app, &history, |conn| remove(conn, &dir, id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::migrate;

    /// A database with one invoice (id 1), and an empty folder for receipts.
    fn setup(name: &str) -> (Connection, PathBuf) {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        conn.execute(
            "INSERT INTO invoices (id, number, client_name, client_key, issue_date, due_date, currency,
                 subtotal_cents, tax_cents, total_cents, exported_at, invoice_json)
             VALUES (1, 'INV-0001', 'Acme', 'acme', '2026-11-01', '2026-12-01', 'CAD', 100, 5, 105, 'now', '{}')",
            [],
        )
        .unwrap();
        let dir = std::env::temp_dir().join(format!("invoice-generator-receipts-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        (conn, dir)
    }

    fn files_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .map(|entries| entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    #[test]
    fn stores_lists_and_removes_receipts() {
        let (conn, dir) = setup("store");
        let png = store_receipt(&conn, &dir, 1, "C:\\Users\\me\\Pictures\\Paid: Oct?.PNG", b"\x89PNG data").unwrap();
        assert_eq!(png.file_name, "Paid: Oct?.PNG");
        assert_eq!(png.kind, "image/png");
        assert_eq!(png.size, 9);
        let pdf = store_receipt(&conn, &dir, 1, "e-transfer.pdf", b"%PDF-1.7").unwrap();
        assert_eq!(files_in(&dir), [format!("{}-Paid_ Oct_.png", png.id), format!("{}-e-transfer.pdf", pdf.id)]);
        assert_eq!(fs::read(stored_path(&conn, &dir, png.id).unwrap()).unwrap(), b"\x89PNG data");

        let listed: Vec<String> = list(&conn, 1).unwrap().into_iter().map(|r| r.file_name).collect();
        assert_eq!(listed, ["Paid: Oct?.PNG", "e-transfer.pdf"]);

        remove(&conn, &dir, png.id).unwrap();
        assert_eq!(files_in(&dir), [format!("{}-e-transfer.pdf", pdf.id)]);
        assert!(stored_path(&conn, &dir, png.id).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_other_files() {
        let (conn, dir) = setup("refuse");
        assert!(store_receipt(&conn, &dir, 1, "setup.exe", b"MZ").unwrap_err().contains("can't be attached"));
        assert!(store_receipt(&conn, &dir, 1, "no-extension", b"x").is_err());
        assert!(store_receipt(&conn, &dir, 1, "empty.png", b"").unwrap_err().contains("empty"));
        assert!(store_receipt(&conn, &dir, 2, "other.png", b"x").unwrap_err().contains("no longer in the history"));
        let big = vec![0u8; MAX_RECEIPT_BYTES + 1];
        assert!(store_receipt(&conn, &dir, 1, "huge.pdf", &big).unwrap_err().contains("25 MB"));
        assert!(files_in(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn removing_an_invoice_removes_its_receipts() {
        let (conn, dir) = setup("cascade");
        store_receipt(&conn, &dir, 1, "a.jpg", b"jpeg").unwrap();
        store_receipt(&conn, &dir, 1, "b.docx", b"docx").unwrap();
        delete_invoice_with_receipts(&conn, &dir, 1).unwrap();
        let left: i64 = conn.query_row("SELECT COUNT(*) FROM receipts", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
        assert!(files_in(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names() {
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("Receipt. .PDF"), "Receipt.pdf");
        assert_eq!(safe_file_name("   "), "receipt");
        assert_eq!(safe_file_name(&format!("{}.jpg", "x".repeat(200))).len(), 84);
        assert_eq!(percent_decode("Capture%20d%E2%80%99%C3%A9cran.png"), "Capture d’écran.png");
        assert_eq!(percent_decode("100%25 paid%2"), "100% paid%2");
    }
}
