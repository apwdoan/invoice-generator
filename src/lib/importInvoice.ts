import type { PdfPageText, PdfText, TextRun } from "../pdf/pdfText";
import { computeTotals, CURRENCIES, roundCents } from "./money";
import { emptyItem, hydrateInvoice } from "./state";
import type { Billing, Client, Invoice, LineItem, PaymentTerms, Pricing, TaxLine } from "./types";

/**
 * Reads an invoice back out of a PDF, for importing invoices made before the
 * history existed.
 *
 * PDFs made by this app are read from their layout (src/pdf/InvoiceDocument.tsx):
 * the labels it prints ("Bill to", "Issued", "Description", "Subtotal" and so on)
 * locate the details, and the table's column headings locate each item's numbers.
 * Every version of the layout has used the same labels. The number and client
 * also come from the PDF's title and subject, which the app has always set.
 *
 * Other PDFs get a best-effort read of the number, dates and total, for the
 * person importing to check and complete.
 */

export interface ImportedInvoice {
  /** Made by Invoice Generator, so its details were read from the known layout. */
  recognized: boolean;
  /** The invoice as far as it could be rebuilt. Missing details are blank. */
  invoice: Invoice;
  /** The amounts printed on the PDF, which are what it billed. Null when not found. */
  subtotalCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
  /** Things the person importing should check. */
  warnings: string[];
}

interface Cell {
  text: string;
  x: number;
  right: number;
  y: number;
  size: number;
  page: number;
}

interface Line {
  y: number;
  page: number;
  cells: Cell[];
}

/** Runs on one baseline that touch (or nearly) become one cell: "$95.00" + "/hr", or words. */
function cellsOf(runs: TextRun[], page: number): Cell[] {
  const cells: Cell[] = [];
  for (const run of [...runs].sort((a, b) => a.x - b.x)) {
    const last = cells[cells.length - 1];
    const gap = last ? run.x - last.right : Infinity;
    if (last && gap < Math.max(last.size, run.size) * 0.6) {
      const space = gap > Math.min(last.size, run.size) * 0.15;
      last.text += (space ? " " : "") + run.str;
      last.right = Math.max(last.right, run.x + run.width);
      last.size = Math.max(last.size, run.size);
    } else {
      cells.push({ text: run.str, x: run.x, right: run.x + run.width, y: run.y, size: run.size, page });
    }
  }
  for (const cell of cells) cell.text = cell.text.replace(/\s+/g, " ").trim();
  return cells.filter((c) => c.text !== "");
}

function linesOf(page: PdfPageText, index: number): Line[] {
  const groups: { y: number; runs: TextRun[] }[] = [];
  for (const run of [...page.runs].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = groups[groups.length - 1];
    if (last && run.y - last.y <= Math.max(1, run.size * 0.3)) last.runs.push(run);
    else groups.push({ y: run.y, runs: [run] });
  }
  return groups.map((g) => ({ y: g.y, page: index, cells: cellsOf(g.runs, index) })).filter((l) => l.cells.length > 0);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function isoDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Finds a date written as "Nov 30, 2026", "30 November 2026" or "2026-11-30" and returns it as YYYY-MM-DD. */
export function findDate(text: string): string | null {
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = /\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(text);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) {
    return isoDate(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]);
  }
  m = /\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(text);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) {
    return isoDate(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]);
  }
  return null;
}

/** The first amount in the text, in cents: "$1,155.00", "-US$5.00", "€12" or "1 155,00" is not supported. */
export function findMoney(text: string): number | null {
  const m = /([-−])?\s*(?:[A-Z]{1,3})?\s?[$€£¥]?\s*([-−])?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/.exec(text);
  if (!m) return null;
  const value = Number(`${m[3].replace(/,/g, "")}.${(m[4] ?? "0").padEnd(2, "0")}`);
  const cents = roundCents(value * 100);
  return m[1] || m[2] ? -cents : cents;
}

/** A plain number such as "1,000", "1.5" or "6 hrs". */
function findNumber(text: string): string {
  const m = /-?\d[\d,]*(?:\.\d+)?/.exec(text);
  return m ? m[0].replace(/,/g, "") : "";
}

function centsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** The currency written as a code ("CAD") or, failing that, implied by its symbol. */
function currencyOf(texts: string[]): string | null {
  for (const text of texts) {
    const code = /\b([A-Z]{3})\b/.exec(text)?.[1];
    if (code && (CURRENCIES as readonly string[]).includes(code)) return code;
  }
  const joined = texts.join(" ");
  if (/US\$/.test(joined)) return "USD";
  if (/A\$/.test(joined)) return "AUD";
  if (/€/.test(joined)) return "EUR";
  if (/£/.test(joined)) return "GBP";
  return null;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const near = (a: number, b: number, tolerance = 3) => Math.abs(a - b) <= tolerance;

/** Leaves room at the foot of each page for the footer, which repeats the number and the business's footer text. */
const FOOTER_SPACE = 56;

function readLayout(pdf: PdfText, base: Invoice): ImportedInvoice | null {
  const pages = pdf.pages.map(linesOf);
  const first = pages[0] ?? [];
  const cells = first.flatMap((l) => l.cells);
  const find = (text: string) => cells.find((c) => c.text === text);
  const billTo = find("Bill to");
  const issued = find("Issued");
  const amountDue = find("Amount due");
  const headerLine = first.find((l) => l.cells.some((c) => c.text === "Description"));
  if (!billTo || !issued || !headerLine) return null;
  const warnings: string[] = [];
  const page1 = pdf.pages[0];
  const inBody = (c: Cell) => c.y < pdf.pages[c.page].height - FOOTER_SPACE;

  /** Cells below a label in its column, left-aligned (or right-aligned for numbers), above `limit`. */
  const below = (label: Cell, limit: number, align: "left" | "right" = "left") =>
    cells
      .filter((c) => c.y > label.y + 0.5 && c.y < limit && (align === "left" ? near(c.x, label.x) : near(c.right, label.right)))
      .sort((a, b) => a.y - b.y);

  // Number and client: from the PDF's title and subject, else from where they're printed.
  let number = /^Invoice (.+)$/.exec(pdf.title.trim())?.[1].trim() ?? "";
  const title = cells.filter((c) => c.text === "Invoice" && c.y < billTo.y).sort((a, b) => b.size - a.size)[0];
  if (!number && title) number = below(title, billTo.y, "right").find((c) => !c.text.startsWith("Reference "))?.text ?? "";
  const reference = cells.find((c) => c.y < billTo.y && c.text.startsWith("Reference "))?.text.slice(10).trim() ?? "";
  const subjectName = pdf.subject.startsWith(`Invoice ${number} for `) ? pdf.subject.slice(`Invoice ${number} for `.length).trim() : "";

  // Bill to: the name, then "Attn:", address lines, email and phone.
  const billLines = below(billTo, headerLine.y).map((c) => c.text);
  let name = subjectName;
  let i = 0;
  if (name) {
    let read = "";
    while (i < billLines.length && norm(name).startsWith(norm(read ? `${read} ${billLines[i]}` : billLines[i]))) {
      read = read ? `${read} ${billLines[i]}` : billLines[i];
      i++;
    }
  } else if (billLines.length > 0 && !billLines[0].startsWith("Attn: ")) {
    name = billLines[0];
    i = 1;
  }
  const client: Client = { name, contact: "", email: "", phone: "", address: "" };
  const address: string[] = [];
  for (const line of billLines.slice(i)) {
    if (line.startsWith("Attn: ")) client.contact = line.slice(6).trim();
    else if (/^\S+@\S+\.\S+$/.test(line)) client.email = line;
    else if (/^[+(]?\d[\d\s().-]*\d$/.test(line) && line.replace(/\D/g, "").length >= 7) client.phone = line;
    else address.push(line);
  }
  client.address = address.join("\n");

  // Dates and terms, in the middle column.
  const dateColumn = below(issued, headerLine.y);
  const issueDate = dateColumn.map((c) => findDate(c.text)).find((d) => d !== null) ?? "";
  const due = dateColumn.find((c) => c.text === "Due");
  const afterDue = due ? dateColumn.filter((c) => c.y > due.y) : [];
  const dueIndex = afterDue.findIndex((c) => findDate(c.text) !== null);
  const dueDate = dueIndex >= 0 ? (findDate(afterDue[dueIndex].text) ?? "") : "";
  const termsText = dueIndex >= 0 ? (afterDue[dueIndex + 1]?.text ?? "") : "";
  let terms: PaymentTerms = "custom";
  let netDays = "30";
  const net = /^Net (\d+) days?$/.exec(termsText);
  if (net) {
    terms = "net";
    netDays = net[1];
  } else if (termsText === "Due immediately") {
    terms = issueDate === dueDate ? "receipt" : "net";
    netDays = "0";
  }

  // The item table runs from the column headings to "Subtotal", possibly over several pages.
  const heading = (...names: string[]) => headerLine.cells.find((c) => names.includes(c.text));
  const qtyHeading = heading("Hours", "Qty");
  const rateHeading = heading("Rate");
  const amountHeading = heading("Amount");
  const descHeading = heading("Description")!;
  const firstNumberColumn = Math.min(...[qtyHeading, rateHeading, amountHeading].filter(Boolean).map((c) => c!.right - 40));
  const tableLines: Line[] = [];
  let totalsLines: Line[] = [];
  outer: for (let p = 0; p < pages.length; p++) {
    for (const [index, line] of pages[p].entries()) {
      if (p === 0 && line.y <= headerLine.y + 0.5) continue;
      if (line.y >= pdf.pages[p].height - FOOTER_SPACE || line.y < 12) continue;
      if (line.cells.some((c) => c.text === "Subtotal")) {
        totalsLines = [...pages[p].slice(index), ...pages.slice(p + 1).flat()].filter((l) => l.cells.some(inBody));
        break outer;
      }
      tableLines.push(line);
    }
  }

  type Column = "desc" | "qty" | "rate" | "amount" | "other";
  const columnOf = (c: Cell): Column => {
    if (amountHeading && near(c.right, amountHeading.right)) return "amount";
    if (rateHeading && near(c.right, rateHeading.right)) return "rate";
    if (qtyHeading && near(c.right, qtyHeading.right)) return "qty";
    if (c.x >= descHeading.x - 3 && c.right < firstNumberColumn) return "desc";
    return "other";
  };
  const subtotalLabel = totalsLines.flatMap((l) => l.cells).find((c) => c.text === "Subtotal");
  const bodySize = subtotalLabel?.size ?? descHeading.size * (9.5 / 8);

  interface Row {
    description: string[];
    detail: string[];
    qty: string;
    rate: string;
    amount: number | null;
    noTax: boolean;
  }
  const rows: Row[] = [];
  const parsedLines = tableLines
    .map((line) => {
      const byColumn = (col: Column) => line.cells.filter((c) => columnOf(c) === col);
      const desc = byColumn("desc");
      const amountCell = byColumn("amount")[0];
      return {
        desc: desc.map((c) => c.text).join(" "),
        size: desc[0]?.size ?? amountCell?.size ?? 0,
        qty: byColumn("qty")[0]?.text ?? "",
        rate: byColumn("rate")[0]?.text ?? "",
        amount: amountCell ? findMoney(amountCell.text) : null,
      };
    })
    .filter((l) => l.desc !== "No line items yet.");
  // One flat rate for the whole invoice: items without amounts, then a "Flat rate" row with the amount.
  const priced = parsedLines.filter((l) => l.amount !== null);
  const flatRow = priced.length === 1 && priced[0].desc === "Flat rate" ? priced[0] : null;
  const pricing: Pricing = flatRow ? "flat" : "items";
  for (const line of parsedLines) {
    if (line === flatRow) break;
    const isBody = line.size >= bodySize * 0.96;
    const current = rows[rows.length - 1];
    if (line.amount !== null || (pricing === "flat" && isBody) || !current) {
      rows.push({ description: line.desc ? [line.desc] : [], detail: [], qty: line.qty, rate: line.rate, amount: line.amount, noTax: false });
    } else if (/^No .+ charged$/.test(line.desc)) {
      current.noTax = true;
    } else if (isBody && current.detail.length === 0) {
      current.description.push(line.desc);
    } else if (line.desc) {
      current.detail.push(line.desc);
    }
  }

  const items: LineItem[] = rows.map((row) => {
    const amount = row.amount ?? 0;
    let billing: Billing;
    if (pricing === "flat") billing = "hourly";
    else if (!qtyHeading || row.rate === "Flat rate") billing = "flat";
    else if (qtyHeading.text === "Hours" || /hrs?$/.test(row.qty) || /\/hr$/.test(row.rate)) billing = "hourly";
    else billing = "unit";
    const unitPrice =
      pricing === "flat" ? "" : billing === "flat" ? centsText(amount) : centsText(findMoney(row.rate) ?? 0);
    return {
      ...emptyItem(billing),
      description: row.description.join(" "),
      detail: row.detail.join("\n"),
      quantity: pricing === "flat" || billing === "flat" ? "1" : findNumber(row.qty) || "1",
      unitPrice,
      taxable: !row.noTax,
    };
  });

  // Totals: Subtotal, a line per tax ("GST (5%)"), then Total.
  const totalCells = totalsLines.flatMap((l) => l.cells);
  const amountRightOf = (label: Cell | undefined) => {
    if (!label) return null;
    const candidates = totalCells
      .filter((c) => c.page === label.page && c.x > label.right && Math.abs(c.y - label.y) <= Math.max(6, label.size))
      .sort((a, b) => b.right - a.right);
    return candidates.map((c) => findMoney(c.text)).find((v) => v !== null) ?? null;
  };
  const totalLabel = totalCells.find((c) => c.text === "Total");
  const subtotalCents = amountRightOf(subtotalLabel);
  const totalCents = amountRightOf(totalLabel);
  const taxes: TaxLine[] = [];
  for (const cell of totalCells) {
    if (!subtotalLabel || !totalLabel) break;
    const after = cell.page > subtotalLabel.page || (cell.page === subtotalLabel.page && cell.y > subtotalLabel.y + 0.5);
    const before = cell.page < totalLabel.page || (cell.page === totalLabel.page && cell.y < totalLabel.y - 0.5);
    const tax = /^(.*?)\s*\(([\d.,]+)%\)$/.exec(cell.text);
    if (after && before && tax) taxes.push({ id: emptyItem().id, label: tax[1] === "Tax" ? "Tax" : tax[1], rate: tax[2].replace(/,/g, "") });
  }

  // Notes, under their label near the end.
  const notesLabel = totalCells.find((c) => c.text === "Notes");
  const notes = notesLabel
    ? totalCells
        .filter((c) => (c.page > notesLabel.page || c.y > notesLabel.y + 0.5) && near(c.x, notesLabel.x) && inBody(c))
        .sort((a, b) => a.page - b.page || a.y - b.y)
        .map((c) => c.text)
        .join("\n")
    : "";

  const currencyCells = amountDue ? below(amountDue, headerLine.y, "right").map((c) => c.text) : [];
  const totalLine = totalLabel ? totalCells.filter((c) => c.page === totalLabel.page && Math.abs(c.y - totalLabel.y) <= 8) : [];
  const currency = currencyOf([...currencyCells, ...totalLine.map((c) => c.text)]) ?? base.currency;

  const invoice = hydrateInvoice(
    {
      number,
      reference,
      issueDate,
      dueDate,
      terms,
      netDays,
      currency,
      client,
      pricing,
      flatFee: flatRow?.amount != null ? centsText(flatRow.amount) : "",
      items: items.length > 0 ? items : [emptyItem()],
      taxes,
      notes,
    },
    base,
  );

  if (!number) warnings.push("The invoice number couldn't be read.");
  if (!issueDate) warnings.push("The issue date couldn't be read.");
  if (totalCents === null) warnings.push("The total couldn't be read.");
  else if (computeTotals(invoice).total !== totalCents) {
    warnings.push("Its line items don't add up to its total, so check them before reusing this invoice.");
  }
  if (page1 && pdf.pages.length > 1 && totalCells.length === 0) warnings.push("The end of the invoice couldn't be found.");
  return {
    recognized: true,
    invoice,
    subtotalCents,
    taxCents: subtotalCents !== null && totalCents !== null ? totalCents - subtotalCents : null,
    totalCents,
    warnings,
  };
}

/** For PDFs from other software: the number, dates, client and total, where they can be found. */
function readLoosely(pdf: PdfText, base: Invoice): ImportedInvoice {
  const lines = pdf.pages.flatMap(linesOf).map((l) => l.cells.map((c) => c.text).join("  "));
  const text = lines.join("\n");
  const number =
    /^Invoice\s+#?\s*(\S+)$/i.exec(pdf.title.trim())?.[1] ??
    /\binvoice\s*(?:no\.?|number|#)\s*[:.]?\s*#?\s*([A-Z0-9][\w\-/.]*)/i.exec(text)?.[1] ??
    "";
  const dateNear = (pattern: RegExp) => {
    for (const line of lines) if (pattern.test(line) && findDate(line)) return findDate(line);
    return null;
  };
  const issueDate = dateNear(/\b(invoice date|issue date|issued|date)\b/i) ?? findDate(text) ?? "";
  const dueDate = dateNear(/\b(due|payable)\b/i) ?? "";
  const amountOn = (pattern: RegExp) => {
    const matches = lines.filter((l) => pattern.test(l) && findMoney(l.replace(/\d{1,2}(\.\d+)?\s*%/g, "")) !== null);
    const last = matches[matches.length - 1];
    if (!last) return null;
    const amounts = [...last.matchAll(/[-−]?\s*(?:[A-Z]{1,3})?\s?[$€£]?\s*\d[\d,]*\.\d{2}/g)].map((m) => findMoney(m[0]));
    return amounts.filter((a): a is number => a !== null).pop() ?? null;
  };
  const totalCents = amountOn(/\b(amount due|balance due|total due)\b/i) ?? amountOn(/^(?!.*subtotal).*\btotal\b/i);
  const subtotalCents = amountOn(/\bsub-?total\b/i);
  let clientName = "";
  for (const [i, line] of lines.entries()) {
    const label = /^(bill(?:ed)? to|invoice to|client|customer|to)\b:?\s*(.*)$/i.exec(line);
    if (label) {
      clientName = (label[2] || lines[i + 1] || "").split("  ")[0].trim();
      break;
    }
  }
  const currency = currencyOf(lines) ?? base.currency;
  const invoice = hydrateInvoice(
    {
      number,
      reference: "",
      issueDate,
      dueDate: dueDate || issueDate,
      terms: "custom",
      currency,
      client: { name: clientName, contact: "", email: "", phone: "", address: "" },
      pricing: "items",
      flatFee: "",
      items: [emptyItem()],
      taxes: [],
      notes: "",
    },
    base,
  );
  const warnings = ["It wasn't made by Invoice Generator, so only the basics could be read. Check them, and add anything missing."];
  return {
    recognized: false,
    invoice,
    subtotalCents,
    taxCents: subtotalCents !== null && totalCents !== null ? totalCents - subtotalCents : null,
    totalCents,
    warnings,
  };
}

/**
 * Rebuilds an invoice from a PDF's text. `base` supplies anything the PDF doesn't
 * say (normally a new invoice), as when loading an older save.
 */
export function readInvoice(pdf: PdfText, base: Invoice): ImportedInvoice {
  const fromApp = [pdf.creator, pdf.producer].includes("Invoice Generator");
  const read = readLayout(pdf, base);
  if (read) {
    if (!fromApp) read.warnings.unshift("It looks like an Invoice Generator invoice, but check what was read.");
    return read;
  }
  return readLoosely(pdf, base);
}
