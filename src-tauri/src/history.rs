//! Past invoices, kept in a SQLite database (`invoices.db`) beside `state.json`.
//!
//! Every PDF export records the invoice under its client. Exporting the same
//! number for the same client again updates that record (keeping whether it
//! was paid, and its receipts) rather than adding a second one.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::receipts;
use crate::{app_data_file, SessionFiles};

const DB_FILE: &str = "invoices.db";

/// The connection is opened on first use, so a problem with the database
/// shows up as a message in the app instead of stopping it from starting.
#[derive(Default)]
pub struct History(Mutex<Option<Connection>>);

/// Schema changes, in order. `PRAGMA user_version` records how many have run.
/// Only ever append: a released migration must not change.
const MIGRATIONS: &[&str] = &["
    CREATE TABLE invoices (
        id             INTEGER PRIMARY KEY,
        number         TEXT NOT NULL,
        client_name    TEXT NOT NULL,
        -- The trimmed, lowercased client name that invoices are grouped by.
        client_key     TEXT NOT NULL,
        issue_date     TEXT NOT NULL,
        due_date       TEXT NOT NULL,
        currency       TEXT NOT NULL,
        subtotal_cents INTEGER NOT NULL,
        tax_cents      INTEGER NOT NULL,
        total_cents    INTEGER NOT NULL,
        -- The date it was marked paid (YYYY-MM-DD), or NULL while unpaid.
        paid_on        TEXT,
        exported_at    TEXT NOT NULL,
        file_path      TEXT,
        -- The whole invoice as it was exported, so it can be opened or copied later.
        invoice_json   TEXT NOT NULL,
        UNIQUE (number, client_key)
    );
    CREATE INDEX invoices_by_client ON invoices (client_key, issue_date);
", "
    -- 1 for invoices read back from a PDF made before the history existed, whose
    -- line items were reconstructed; 0 once the app has exported it.
    ALTER TABLE invoices ADD COLUMN imported INTEGER NOT NULL DEFAULT 0;
", "
    -- Proof of payment: screenshots, PDFs or documents, copied into the receipts
    -- folder beside this database as stored_name. Removing an invoice removes its receipts.
    CREATE TABLE receipts (
        id          INTEGER PRIMARY KEY,
        invoice_id  INTEGER NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
        -- The name of the file that was attached, as shown in the app.
        file_name   TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        kind        TEXT NOT NULL,
        size        INTEGER NOT NULL,
        added_at    TEXT NOT NULL
    );
    CREATE INDEX receipts_by_invoice ON receipts (invoice_id);
"];

/// Brings the database up to the current schema, one migration per transaction.
/// Also turns on foreign keys, which SQLite leaves off for each new connection.
pub(crate) fn migrate(conn: &mut Connection) -> Result<(), String> {
    conn.pragma_update(None, "foreign_keys", true).map_err(|e| e.to_string())?;
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let current = MIGRATIONS.len() as i64;
    if version > current {
        return Err(format!(
            "it was made by a newer version of the app (schema {version}; this version knows up to {current})"
        ));
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
        let next = index as i64 + 1;
        apply_migration(conn, sql, next).map_err(|e| format!("schema change {next} failed: {e}"))?;
    }
    Ok(())
}

fn apply_migration(conn: &mut Connection, sql: &str, version: i64) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(sql)?;
    tx.pragma_update(None, "user_version", version)?;
    tx.commit()
}

fn open(app: &AppHandle) -> Result<Connection, String> {
    let path = app_data_file(app, DB_FILE)?;
    let mut conn = Connection::open(&path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| format!("Could not set up {}: {e}", path.display()))?;
    migrate(&mut conn).map_err(|e| format!("Could not set up {}: {e}", path.display()))?;
    Ok(conn)
}

/// Runs `f` with the database, opening it the first time.
pub(crate) fn with_conn<T>(
    app: &AppHandle,
    history: &History,
    f: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = history.0.lock().unwrap();
    if guard.is_none() {
        *guard = Some(open(app)?);
    }
    f(guard.as_ref().expect("opened above"))
}

/// As `with_conn`, for work that only touches the database.
pub(crate) fn with_db<T>(
    app: &AppHandle,
    history: &History,
    f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
) -> Result<T, String> {
    with_conn(app, history, |conn| f(conn).map_err(|e| format!("The invoice history could not be updated: {e}")))
}

/// An invoice being recorded, as sent by the webview when it exports one or imports an old PDF.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewRecord {
    /// Read from an old PDF rather than exported now. Imports never replace a record.
    #[serde(default)]
    imported: bool,
    /// When it was paid, for imports. Exports leave a record's paid date as it was.
    #[serde(default)]
    paid_on: Option<String>,
    number: String,
    client_name: String,
    issue_date: String,
    due_date: String,
    currency: String,
    subtotal_cents: i64,
    tax_cents: i64,
    total_cents: i64,
    file_path: Option<String>,
    invoice_json: String,
}

/// A recorded invoice, without the full invoice (see `get_past_invoice`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastInvoice {
    id: i64,
    number: String,
    client_name: String,
    client_key: String,
    issue_date: String,
    due_date: String,
    currency: String,
    subtotal_cents: i64,
    tax_cents: i64,
    total_cents: i64,
    paid_on: Option<String>,
    exported_at: String,
    file_path: Option<String>,
    imported: bool,
    receipt_count: i64,
}

const COLUMNS: &str = "id, number, client_name, client_key, issue_date, due_date, currency, \
    subtotal_cents, tax_cents, total_cents, paid_on, exported_at, file_path, imported, \
    (SELECT COUNT(*) FROM receipts WHERE receipts.invoice_id = invoices.id)";

fn past_invoice(row: &Row) -> rusqlite::Result<PastInvoice> {
    Ok(PastInvoice {
        id: row.get(0)?,
        number: row.get(1)?,
        client_name: row.get(2)?,
        client_key: row.get(3)?,
        issue_date: row.get(4)?,
        due_date: row.get(5)?,
        currency: row.get(6)?,
        subtotal_cents: row.get(7)?,
        tax_cents: row.get(8)?,
        total_cents: row.get(9)?,
        paid_on: row.get(10)?,
        exported_at: row.get(11)?,
        file_path: row.get(12)?,
        imported: row.get(13)?,
        receipt_count: row.get(14)?,
    })
}

/// YYYY-MM-DD with plausible month and day numbers.
fn is_iso_date(value: &str) -> bool {
    let parts: Vec<&str> = value.split('-').collect();
    let number = |s: &str, len: usize| s.len() == len && s.bytes().all(|b| b.is_ascii_digit());
    parts.len() == 3
        && number(parts[0], 4)
        && number(parts[1], 2)
        && number(parts[2], 2)
        && (1..=12).contains(&parts[1].parse::<u32>().unwrap_or(0))
        && (1..=31).contains(&parts[2].parse::<u32>().unwrap_or(0))
}

/// Inserts a record, or updates the one with the same number for the same client.
/// Whether it was paid is kept, and so is its PDF unless a new one is given.
/// An import that matches an existing record changes nothing and returns `None`.
fn upsert(conn: &Connection, record: &NewRecord, file_path: Option<&str>) -> rusqlite::Result<Option<PastInvoice>> {
    let client_name = record.client_name.trim();
    let client_key = client_name.to_lowercase();
    let insert = "INSERT INTO invoices (number, client_name, client_key, issue_date, due_date, currency,
             subtotal_cents, tax_cents, total_cents, exported_at, file_path, invoice_json, paid_on, imported)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), ?10, ?11, ?12, ?13)";
    let on_conflict = if record.imported {
        "ON CONFLICT (number, client_key) DO NOTHING"
    } else {
        "ON CONFLICT (number, client_key) DO UPDATE SET
             client_name = excluded.client_name,
             issue_date = excluded.issue_date,
             due_date = excluded.due_date,
             currency = excluded.currency,
             subtotal_cents = excluded.subtotal_cents,
             tax_cents = excluded.tax_cents,
             total_cents = excluded.total_cents,
             exported_at = excluded.exported_at,
             file_path = COALESCE(excluded.file_path, invoices.file_path),
             invoice_json = excluded.invoice_json,
             imported = 0"
    };
    let paid_on = if record.imported { record.paid_on.as_deref().filter(|d| is_iso_date(d)) } else { None };
    let id: Option<i64> = conn
        .query_row(
            &format!("{insert} {on_conflict} RETURNING id"),
            params![
                record.number.trim(),
                client_name,
                client_key,
                record.issue_date,
                record.due_date,
                record.currency,
                record.subtotal_cents,
                record.tax_cents,
                record.total_cents,
                file_path,
                record.invoice_json,
                paid_on,
                record.imported,
            ],
            |row| row.get(0),
        )
        .optional()?;
    id.map(|id| conn.query_row(&format!("SELECT {COLUMNS} FROM invoices WHERE id = ?1"), [id], past_invoice))
        .transpose()
}

fn list(conn: &Connection) -> rusqlite::Result<Vec<PastInvoice>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM invoices ORDER BY issue_date DESC, id DESC"))?;
    let rows = stmt.query_map([], past_invoice)?;
    rows.collect()
}

/// Adds an exported invoice to its client's history, or updates it if that
/// client already has an invoice with this number. Returns `None` for an
/// import that is already in the history.
#[tauri::command]
pub fn record_invoice(
    app: AppHandle,
    history: State<'_, History>,
    exported: State<'_, SessionFiles>,
    record: NewRecord,
) -> Result<Option<PastInvoice>, String> {
    serde_json::from_str::<serde_json::Value>(&record.invoice_json)
        .map_err(|e| format!("Refusing to record an invoice that isn't valid JSON: {e}"))?;
    // Only a file this session actually wrote or picked can be linked, so the history
    // can't be used to open arbitrary paths later.
    let file_path = record
        .file_path
        .as_deref()
        .filter(|p| exported.0.lock().unwrap().contains(Path::new(p)));
    with_db(&app, &history, |conn| upsert(conn, &record, file_path))
}

/// Every recorded invoice, newest first.
#[tauri::command]
pub fn list_past_invoices(app: AppHandle, history: State<'_, History>) -> Result<Vec<PastInvoice>, String> {
    with_db(&app, &history, list)
}

/// The full invoice as it was exported, as JSON.
#[tauri::command]
pub fn get_past_invoice(app: AppHandle, history: State<'_, History>, id: i64) -> Result<String, String> {
    with_db(&app, &history, |conn| {
        conn.query_row("SELECT invoice_json FROM invoices WHERE id = ?1", [id], |row| row.get(0))
            .optional()
    })?
    .ok_or_else(|| "That invoice is no longer in the history".into())
}

/// Marks an invoice paid on a date (YYYY-MM-DD), or unpaid again with `None`.
#[tauri::command]
pub fn set_invoice_paid(
    app: AppHandle,
    history: State<'_, History>,
    id: i64,
    paid_on: Option<String>,
) -> Result<(), String> {
    if let Some(date) = &paid_on {
        if !is_iso_date(date) {
            return Err(format!("{date} is not a date"));
        }
    }
    with_db(&app, &history, |conn| {
        conn.execute("UPDATE invoices SET paid_on = ?2 WHERE id = ?1", params![id, paid_on])
            .map(|_| ())
    })
}

/// Removes an invoice from the history, with its receipts. Its PDF is left where it is.
#[tauri::command]
pub fn delete_past_invoice(app: AppHandle, history: State<'_, History>, id: i64) -> Result<(), String> {
    let dir = receipts::receipts_dir(&app)?;
    with_conn(&app, &history, |conn| receipts::delete_invoice_with_receipts(conn, &dir, id))
}

/// Whether a PDF was recorded as an export, so it may be opened from the history.
pub fn has_file(app: &AppHandle, history: &History, path: &Path) -> bool {
    let path = path.to_string_lossy();
    with_db(app, history, |conn| {
        conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM invoices WHERE file_path = ?1)",
            [path.as_ref()],
            |row| row.get(0),
        )
    })
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(number: &str, client: &str, issued: &str, total: i64) -> NewRecord {
        NewRecord {
            imported: false,
            paid_on: None,
            number: number.into(),
            client_name: client.into(),
            issue_date: issued.into(),
            due_date: "2026-12-31".into(),
            currency: "CAD".into(),
            subtotal_cents: total,
            tax_cents: 0,
            total_cents: total,
            file_path: None,
            invoice_json: "{}".into(),
        }
    }

    fn database() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        conn
    }

    #[test]
    fn migrations_run_once() {
        let mut conn = database();
        migrate(&mut conn).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);
    }

    #[test]
    fn refuses_a_newer_schema() {
        let mut conn = database();
        conn.pragma_update(None, "user_version", 99).unwrap();
        assert!(migrate(&mut conn).unwrap_err().contains("newer version"));
    }

    #[test]
    fn re_exporting_updates_the_record_and_keeps_it_paid() {
        let conn = database();
        let first = upsert(&conn, &record("INV-0001", "Acme", "2026-11-01", 1000), Some("C:/a.pdf")).unwrap().unwrap();
        conn.execute("UPDATE invoices SET paid_on = '2026-11-20' WHERE id = ?1", [first.id]).unwrap();

        // The same number for the same client, however its name is spaced or capitalised.
        let again = upsert(&conn, &record(" INV-0001 ", " ACME ", "2026-11-02", 2500), None).unwrap().unwrap();
        assert_eq!(again.id, first.id);
        assert_eq!(again.total_cents, 2500);
        assert_eq!(again.client_name, "ACME");
        assert_eq!(again.paid_on.as_deref(), Some("2026-11-20"));
        assert_eq!(again.file_path.as_deref(), Some("C:/a.pdf"));

        // The same number for another client is a separate record.
        let other = upsert(&conn, &record("INV-0001", "Globex", "2026-11-03", 700), None).unwrap().unwrap();
        assert_ne!(other.id, first.id);

        let order: Vec<(String, String)> = list(&conn).unwrap().into_iter().map(|p| (p.client_key, p.issue_date)).collect();
        assert_eq!(
            order,
            [("globex".to_string(), "2026-11-03".to_string()), ("acme".to_string(), "2026-11-02".to_string())]
        );
    }

    #[test]
    fn imports_never_replace_a_record_and_exports_take_them_over() {
        let conn = database();
        let exported = upsert(&conn, &record("INV-0001", "Acme", "2026-11-01", 1000), None).unwrap().unwrap();
        assert!(!exported.imported);

        let mut old = record("INV-0001", "Acme", "2026-01-01", 1);
        old.imported = true;
        assert!(upsert(&conn, &old, None).unwrap().is_none(), "an import matching a record is skipped");
        assert_eq!(list(&conn).unwrap()[0].total_cents, 1000);

        let mut older = record("INV-0000", "Acme", "2025-12-01", 500);
        older.imported = true;
        older.paid_on = Some("2025-12-20".into());
        let imported = upsert(&conn, &older, None).unwrap().unwrap();
        assert!(imported.imported);
        assert_eq!(imported.paid_on.as_deref(), Some("2025-12-20"));

        // Exporting it from the app makes it a real export, still paid.
        let mut export = record("INV-0000", "Acme", "2025-12-01", 500);
        export.paid_on = Some("2030-01-01".into());
        let taken_over = upsert(&conn, &export, None).unwrap().unwrap();
        assert_eq!(taken_over.id, imported.id);
        assert!(!taken_over.imported);
        assert_eq!(taken_over.paid_on.as_deref(), Some("2025-12-20"), "exports don't change the paid date");
    }

    #[test]
    fn dates() {
        assert!(is_iso_date("2026-11-30"));
        assert!(!is_iso_date("2026-13-01"));
        assert!(!is_iso_date("30/11/2026"));
        assert!(!is_iso_date(""));
    }
}
