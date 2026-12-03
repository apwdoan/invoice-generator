import { invoke, isTauri } from "@tauri-apps/api/core";
import { clientKey, newestFirst } from "./history";
import { baseName, receiptKind, receiptProblem } from "./receipts";
import type { NewPastInvoice, PastInvoice, Receipt } from "./types";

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
type StoredPast = Omit<PastInvoice, "receiptCount"> & { invoiceJson: string };

/**
 * Receipts in a plain browser live only in memory until the page reloads: files are
 * too big for localStorage, and the browser mode is only for working on the interface.
 */
const memoryReceipts: { receipt: Receipt; bytes: Uint8Array }[] = [];
let nextReceiptId = 1;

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
  return { ...entry, receiptCount: memoryReceipts.filter((r) => r.receipt.invoiceId === entry.id).length };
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

/** Removes an invoice from the history, with its receipts. Its PDF stays where it is. */
export async function deletePastInvoice(id: number): Promise<void> {
  if (inDesktopApp) return invoke("delete_past_invoice", { id });
  writeHistory(readHistory().filter((e) => e.id !== id));
  for (let i = memoryReceipts.length - 1; i >= 0; i--) if (memoryReceipts[i].receipt.invoiceId === id) memoryReceipts.splice(i, 1);
}

/** Attaches a payment receipt to a past invoice. The app keeps its own copy of the file. */
export async function addReceipt(invoiceId: number, name: string, bytes: Uint8Array): Promise<Receipt> {
  if (inDesktopApp) {
    // Header values must be ASCII, so the name travels URI-encoded.
    return invoke<Receipt>("add_receipt", bytes, {
      headers: { "x-invoice-id": String(invoiceId), "x-file-name": encodeURIComponent(name) },
    });
  }
  const problem = receiptProblem(name, bytes.length);
  if (problem) throw new Error(problem);
  if (!readHistory().some((e) => e.id === invoiceId)) throw new Error("That invoice is no longer in the history");
  const receipt: Receipt = {
    id: nextReceiptId++,
    invoiceId,
    fileName: baseName(name),
    kind: receiptKind(name) ?? "application/octet-stream",
    size: bytes.length,
    addedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  };
  memoryReceipts.push({ receipt, bytes });
  return receipt;
}

/** An invoice's receipts, in the order they were attached. */
export async function listReceipts(invoiceId: number): Promise<Receipt[]> {
  if (inDesktopApp) return invoke<Receipt[]>("list_receipts", { invoiceId });
  return memoryReceipts.filter((r) => r.receipt.invoiceId === invoiceId).map((r) => r.receipt);
}

function memoryReceipt(id: number) {
  const found = memoryReceipts.find((r) => r.receipt.id === id);
  if (!found) throw new Error("That receipt is no longer attached");
  return found;
}

/** A receipt's contents, for showing pictures. */
export async function readReceipt(id: number): Promise<Uint8Array> {
  if (inDesktopApp) return new Uint8Array(await invoke<ArrayBuffer>("read_receipt", { id }));
  return memoryReceipt(id).bytes;
}

/** Opens a receipt in the system's default app (in a browser, a new tab). */
export async function openReceipt(id: number): Promise<void> {
  if (inDesktopApp) return invoke("open_receipt", { id });
  const { receipt, bytes } = memoryReceipt(id);
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: receipt.kind }));
  window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Shows a receipt's copy in Finder / File Explorer. Only in the desktop app. */
export async function revealReceipt(id: number): Promise<void> {
  if (inDesktopApp) await invoke("reveal_receipt", { id });
}

/** Detaches a receipt and deletes the app's copy of it. */
export async function deleteReceipt(id: number): Promise<void> {
  if (inDesktopApp) return invoke("delete_receipt", { id });
  memoryReceipts.splice(memoryReceipts.indexOf(memoryReceipt(id)), 1);
}
