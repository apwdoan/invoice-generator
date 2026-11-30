import { invoke, isTauri } from "@tauri-apps/api/core";
import { clientKey, newestFirst } from "./history";
import type { NewPastInvoice, PastInvoice } from "./types";

/**
 * Everything that touches the desktop lives here. When the UI runs in a plain
 * browser (npm run dev), it falls back to localStorage and a download link so
 * the interface can still be worked on without the Rust side.
 */

const STORAGE_KEY = "invoice-generator-state";
export const inDesktopApp = isTauri();

export async function loadState(): Promise<string | null> {
  if (inDesktopApp) return invoke<string | null>("load_state");
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export async function saveState(json: string): Promise<void> {
  if (inDesktopApp) {
    await invoke("save_state", { json });
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, json);
  } catch {
    /* storage unavailable: nothing to persist to */
  }
}

/** Header values must be plain ASCII, so the suggested file name is simplified. */
export function safeFileName(name: string): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 ._-]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return `${ascii || "invoice"}.pdf`;
}

/**
 * Asks where to save and writes the PDF. Resolves to the saved path,
 * or null if the save dialog was cancelled.
 */
export async function exportPdf(bytes: Uint8Array, fileName: string): Promise<string | null> {
  if (inDesktopApp) {
    return invoke<string | null>("export_pdf", bytes, {
      headers: { "x-file-name": fileName },
    });
  }
  const blob = new Blob([bytes as BlobPart], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}

export async function openExported(path: string): Promise<void> {
  if (inDesktopApp) await invoke("open_exported", { path });
}

export async function revealExported(path: string): Promise<void> {
  if (inDesktopApp) await invoke("reveal_exported", { path });
}

export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/*
 * Past invoices. The desktop app keeps them in a SQLite database (src-tauri/src/history.rs);
 * in a plain browser they go to localStorage with the same behaviour, so the Clients tab can
 * still be worked on.
 */

const HISTORY_KEY = "invoice-generator-history";
type StoredPast = PastInvoice & { invoiceJson: string };

function readHistory(): StoredPast[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(list) ? (list as StoredPast[]) : [];
  } catch {
    return [];
  }
}

function writeHistory(list: StoredPast[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: nothing to persist to */
  }
}

function withoutInvoice({ invoiceJson: _, ...entry }: StoredPast): PastInvoice {
  return entry;
}

/**
 * Adds an exported invoice to its client's history, or updates the one with the same number
 * for that client. An import that matches one already there changes nothing and returns null.
 */
export async function recordInvoice(record: NewPastInvoice): Promise<PastInvoice | null> {
  if (inDesktopApp) return invoke<PastInvoice | null>("record_invoice", { record });
  const list = readHistory();
  const number = record.number.trim();
  const clientName = record.clientName.trim();
  const key = clientKey(clientName);
  const existing = list.find((e) => e.number === number && e.clientKey === key);
  if (existing && record.imported) return null;
  const { imported = false, paidOn = null, ...fields } = record;
  const entry: StoredPast = {
    ...fields,
    id: existing?.id ?? Math.max(0, ...list.map((e) => e.id)) + 1,
    number,
    clientName,
    clientKey: key,
    paidOn: existing ? existing.paidOn : imported ? paidOn : null,
    exportedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    filePath: record.filePath ?? existing?.filePath ?? null,
    imported,
  };
  writeHistory(existing ? list.map((e) => (e === existing ? entry : e)) : [...list, entry]);
  return withoutInvoice(entry);
}

/** Every recorded invoice, newest first. */
export async function listPastInvoices(): Promise<PastInvoice[]> {
  if (inDesktopApp) return invoke<PastInvoice[]>("list_past_invoices");
  return readHistory().map(withoutInvoice).sort(newestFirst);
}

/** The full invoice as it was exported, as JSON. */
export async function getPastInvoice(id: number): Promise<string> {
  if (inDesktopApp) return invoke<string>("get_past_invoice", { id });
  const entry = readHistory().find((e) => e.id === id);
  if (!entry) throw new Error("That invoice is no longer in the history");
  return entry.invoiceJson;
}

/** Marks an invoice paid on a date, or unpaid again with null. */
export async function setInvoicePaid(id: number, paidOn: string | null): Promise<void> {
  if (inDesktopApp) return invoke("set_invoice_paid", { id, paidOn });
  writeHistory(readHistory().map((e) => (e.id === id ? { ...e, paidOn } : e)));
}

/** A PDF picked for import: its name, its path in the desktop app, and a way to read it. */
export interface PickedPdf {
  name: string;
  path: string | null;
  read: () => Promise<Uint8Array>;
}

/** Asks for invoice PDFs to import. An empty list means nothing was picked. */
export async function pickInvoicePdfs(): Promise<PickedPdf[]> {
  if (inDesktopApp) {
    const paths = await invoke<string[]>("choose_invoice_pdfs");
    return paths.map((path) => ({
      name: fileNameOf(path),
      path,
      read: async () => new Uint8Array(await invoke<ArrayBuffer>("read_picked_pdf", { path })),
    }));
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.multiple = true;
    input.hidden = true;
    const done = (files: File[]) => {
      input.remove();
      resolve(files.map((file) => ({ name: file.name, path: null, read: async () => new Uint8Array(await file.arrayBuffer()) })));
    };
    input.addEventListener("change", () => done([...(input.files ?? [])]));
    input.addEventListener("cancel", () => done([]));
    document.body.append(input);
    input.click();
  });
}

/** Removes an invoice from the history. Its PDF stays where it is. */
export async function deletePastInvoice(id: number): Promise<void> {
  if (inDesktopApp) return invoke("delete_past_invoice", { id });
  writeHistory(readHistory().filter((e) => e.id !== id));
}
