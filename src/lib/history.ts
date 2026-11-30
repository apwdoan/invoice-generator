import { daysBetween, addDays, dueDateFor, todayIso } from "./dates";
import { draftOf, isBlankInvoice, releaseNumber } from "./drafts";
import type { ImportedInvoice } from "./importInvoice";
import { computeTotals, parseAmount, roundCents } from "./money";
import { formatInvoiceNumber, newId } from "./state";
import type { AppState, Invoice, NewPastInvoice, PastInvoice } from "./types";

/**
 * Past invoices: every exported invoice is recorded in a SQLite database
 * (src-tauri/src/history.rs) under its client. These helpers shape what the
 * database returns for the Clients tab, and turn past invoices back into new ones.
 */

/** How invoices are grouped by client: by name, ignoring case and stray spaces. */
export function clientKey(name: string): string {
  return name.trim().toLowerCase();
}

/** What to record for an invoice that was just exported. */
export function recordFor(invoice: Invoice, filePath: string | null): NewPastInvoice {
  const totals = computeTotals(invoice);
  return {
    number: invoice.number.trim(),
    clientName: invoice.client.name.trim(),
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    currency: invoice.currency,
    subtotalCents: totals.subtotal,
    taxCents: totals.total - totals.subtotal,
    totalCents: totals.total,
    filePath,
    invoiceJson: JSON.stringify(invoice),
  };
}

export type PaymentStatus = "paid" | "overdue" | "unpaid";

/** Unpaid invoices are overdue from the day after their due date. */
export function paymentStatus(entry: Pick<PastInvoice, "paidOn" | "dueDate">, today: string = todayIso()): PaymentStatus {
  if (entry.paidOn) return "paid";
  return entry.dueDate !== "" && entry.dueDate < today ? "overdue" : "unpaid";
}

export function newestFirst(a: PastInvoice, b: PastInvoice): number {
  return b.issueDate.localeCompare(a.issueDate) || b.id - a.id;
}

/** Cents by currency, so CAD and USD invoices are never added together. */
export type Amounts = Record<string, number>;

function add(amounts: Amounts, currency: string, cents: number) {
  amounts[currency] = (amounts[currency] ?? 0) + cents;
}

export function sumAmounts(list: Amounts[]): Amounts {
  const total: Amounts = {};
  for (const amounts of list) for (const [currency, cents] of Object.entries(amounts)) add(total, currency, cents);
  return total;
}

/** Currencies with a non-zero amount, largest first. */
export function amountList(amounts: Amounts): { currency: string; cents: number }[] {
  return Object.entries(amounts)
    .filter(([, cents]) => cents !== 0)
    .map(([currency, cents]) => ({ currency, cents }))
    .sort((a, b) => b.cents - a.cents);
}

export interface ClientHistory {
  key: string;
  /** As written on the client's latest invoice. Empty for invoices without a client. */
  name: string;
  /** Newest first. */
  invoices: PastInvoice[];
  billed: Amounts;
  paid: Amounts;
  outstanding: Amounts;
  overdue: number;
  lastIssued: string;
}

/** Past invoices grouped by client, alphabetically, with invoices that have no client last. */
export function groupByClient(entries: PastInvoice[], today: string = todayIso()): ClientHistory[] {
  const clients = new Map<string, ClientHistory>();
  for (const entry of [...entries].sort(newestFirst)) {
    let client = clients.get(entry.clientKey);
    if (!client) {
      client = {
        key: entry.clientKey,
        name: entry.clientName,
        invoices: [],
        billed: {},
        paid: {},
        outstanding: {},
        overdue: 0,
        lastIssued: entry.issueDate,
      };
      clients.set(entry.clientKey, client);
    }
    client.invoices.push(entry);
    add(client.billed, entry.currency, entry.totalCents);
    const status = paymentStatus(entry, today);
    add(status === "paid" ? client.paid : client.outstanding, entry.currency, entry.totalCents);
    if (status === "overdue") client.overdue += 1;
  }
  return [...clients.values()].sort((a, b) => {
    if (!a.name || !b.name) return a.name ? -1 : b.name ? 1 : 0;
    return a.name.localeCompare(b.name, "en-CA", { sensitivity: "base" });
  });
}

/**
 * A new invoice based on a past one: same client, items, terms, taxes and notes,
 * with a new number, today's date and a due date that follows the same terms.
 */
export function copyOfPast(past: Invoice, number: string, today: string = todayIso()): Invoice {
  const gap = past.terms === "custom" ? daysBetween(past.issueDate, past.dueDate) : null;
  return {
    ...past,
    number,
    reference: "",
    issueDate: today,
    dueDate: gap != null ? addDays(today, Math.max(0, gap)) : dueDateFor(today, past.terms, past.netDays, today),
    items: past.items.map((item) => ({ ...item, id: newId() })),
    taxes: past.taxes.map((tax) => ({ ...tax, id: newId() })),
  };
}

/**
 * Starts a new invoice as a copy of a past one. The invoice in the editor goes to drafts,
 * or, if blank, is let go and its number is used for the copy.
 */
export function duplicateIntoEditor(state: AppState, past: Invoice, savedAt?: string, today?: string): AppState {
  const blank = isBlankInvoice(state.invoice);
  const settings = blank
    ? releaseNumber(state.settings, state.invoice, state.drafts.map((d) => d.invoice.number))
    : state.settings;
  return {
    ...state,
    invoice: copyOfPast(past, formatInvoiceNumber(settings, settings.nextNumber), today),
    drafts: blank ? state.drafts : [draftOf(state.invoice, savedAt), ...state.drafts],
    settings: { ...settings, nextNumber: settings.nextNumber + 1 },
  };
}

/** One PDF being imported, as shown for review. The fields are as edited. */
export interface ImportRow {
  key: string;
  fileName: string;
  /** Where the PDF is, in the desktop app. */
  path: string | null;
  status: "reading" | "read" | "failed";
  error: string;
  include: boolean;
  number: string;
  clientName: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  /** As typed, e.g. "1,155.00". */
  total: string;
  /** Empty while unpaid. */
  paidOn: string;
  read: ImportedInvoice | null;
}

export function pendingImportRow(key: string, fileName: string, path: string | null): ImportRow {
  return {
    key,
    fileName,
    path,
    status: "reading",
    error: "",
    include: true,
    number: "",
    clientName: "",
    issueDate: "",
    dueDate: "",
    currency: "CAD",
    total: "",
    paidOn: "",
    read: null,
  };
}

/**
 * What was read from a PDF, ready to review. Invoices past their due date are taken to be
 * paid on it, since most old invoices are; the review shows this so any still owed can be cleared.
 */
export function readImportRow(read: ImportedInvoice, today: string = todayIso()): Partial<ImportRow> {
  const invoice = read.invoice;
  return {
    status: "read",
    read,
    number: invoice.number,
    clientName: invoice.client.name,
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    currency: invoice.currency,
    total: read.totalCents === null ? "" : (read.totalCents / 100).toFixed(2),
    paidOn: invoice.dueDate !== "" && invoice.dueDate < today ? invoice.dueDate : "",
  };
}

/** Why a row can't be imported as it stands, or null when it can. */
export function importProblem(row: ImportRow, rows: ImportRow[], history: PastInvoice[]): string | null {
  if (row.status === "reading") return "Reading…";
  if (row.status === "failed") return row.error;
  const number = row.number.trim();
  if (!number) return "Add the invoice number";
  if (!row.issueDate) return "Add the issue date";
  if (!/\d/.test(row.total)) return "Add the total";
  const key = clientKey(row.clientName);
  if (history.some((h) => h.clientKey === key && h.number === number)) return "Already in the history";
  const first = rows.find((r) => r.status === "read" && clientKey(r.clientName) === key && r.number.trim() === number);
  if (first && first !== row) return "The same invoice as another file above";
  return null;
}

/** What to record for a reviewed row. The invoice itself takes the edited number, client and dates. */
export function recordForImport(row: ImportRow): NewPastInvoice {
  const read = row.read;
  const totalCents = roundCents(parseAmount(row.total) * 100);
  const subtotalCents = read && read.totalCents === totalCents && read.subtotalCents !== null ? read.subtotalCents : totalCents;
  const base = read?.invoice;
  const invoice = base && {
    ...base,
    number: row.number.trim(),
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    client: { ...base.client, name: row.clientName.trim() },
  };
  return {
    number: row.number.trim(),
    clientName: row.clientName.trim(),
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    currency: row.currency,
    subtotalCents,
    taxCents: totalCents - subtotalCents,
    totalCents,
    filePath: row.path,
    invoiceJson: JSON.stringify(invoice ?? {}),
    imported: true,
    paidOn: row.paidOn || null,
  };
}
