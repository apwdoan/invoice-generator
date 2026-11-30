/**
 * Renders invoices with the app's own PDF layout, reads them back with the importer,
 * and checks that what comes back is what went in:
 *   npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { findDate, findMoney, readInvoice } from "../src/lib/importInvoice";
import { computeTotals } from "../src/lib/money";
import { defaultProfile, emptyItem, initialState } from "../src/lib/state";
import type { BusinessProfile, Invoice, LineItem, PageSize } from "../src/lib/types";
import { FONT_FILES, registerInvoiceFonts } from "../src/pdf/fonts";
import { extractPdfText, type PdfText } from "../src/pdf/pdfText";
import { renderInvoicePdf } from "../src/pdf/render";

const fontDir = fileURLToPath(new URL("../src/assets/fonts/", import.meta.url));
const files = (f: typeof FONT_FILES.sans) => ({ regular: fontDir + f.regular, italic: fontDir + f.italic, semibold: fontDir + f.semibold });
registerInvoiceFonts({ sans: files(FONT_FILES.sans), serif: files(FONT_FILES.serif), mono: files(FONT_FILES.mono) });

const base = initialState().invoice;
const profile: BusinessProfile = {
  ...defaultProfile,
  name: "Abstraction Software",
  address: "1 Jasper Ave\nEdmonton AB",
  email: "hi@example.com",
  taxNumber: "123456789 RT0001",
  defaultNotes: "Default notes that an import shouldn't pick up",
};

function invoice(fields: Partial<Invoice>): Invoice {
  return {
    ...base,
    number: "INV-0042",
    issueDate: "2026-09-05",
    dueDate: "2026-10-05",
    terms: "net",
    netDays: "30",
    client: { name: "Northwind Traders", contact: "", email: "", phone: "", address: "" },
    notes: "",
    ...fields,
  };
}

async function roundTrip(original: Invoice, options: { pageSize?: PageSize; fit?: boolean; font?: BusinessProfile["font"] } = {}) {
  const { bytes } = await renderInvoicePdf(
    { profile: { ...profile, font: options.font ?? "sans" }, invoice: original, pageSize: options.pageSize ?? "LETTER" },
    { fitOnePage: options.fit ?? true },
  );
  return readInvoice(await extractPdfText(bytes), base);
}

const withoutIds = (items: LineItem[]) => items.map(({ id: _, ...rest }) => rest);
/** Prices come back with two decimals, as the PDF prints them. */
const asPrinted = (items: LineItem[]) =>
  withoutIds(items).map((item) => ({ ...item, unitPrice: item.unitPrice === "" ? "" : Number(item.unitPrice).toFixed(2) }));

describe("reading back invoices made by the app", () => {
  it("reads every detail of an invoice with mixed billing", async () => {
    const original = invoice({
      reference: "PO 7781",
      client: {
        name: "Northwind Traders",
        contact: "Ana Trujillo",
        email: "ap@northwind.example",
        phone: "780-555-0199",
        address: "100 Main St\nEdmonton AB T5J 0N3",
      },
      items: [
        { ...emptyItem("hourly"), description: "Website audit", detail: "Lighthouse runs\nSecurity headers", quantity: "6", unitPrice: "95" },
        { ...emptyItem("unit"), description: "Domain renewal", quantity: "2", unitPrice: "24.5", taxable: false },
        { ...emptyItem("flat"), description: "Hosting setup", unitPrice: "180" },
      ],
      notes: "Pay by e-transfer to billing@example.com.\nThank you!",
    });
    const read = await roundTrip(original);
    assert.equal(read.recognized, true);
    assert.deepEqual(read.warnings, []);
    const { items, taxes, ...rest } = read.invoice;
    const { items: originalItems, taxes: originalTaxes, ...originalRest } = original;
    assert.deepEqual(rest, originalRest);
    assert.deepEqual(withoutIds(items), asPrinted(originalItems));
    assert.deepEqual(
      taxes.map((t) => [t.label, t.rate]),
      originalTaxes.map((t) => [t.label, t.rate]),
    );
    assert.equal(read.totalCents, computeTotals(original).total);
    assert.equal(read.subtotalCents, computeTotals(original).subtotal);
  });

  it("reads hourly items, wrapped descriptions and a page scaled down to fit", async () => {
    const items = Array.from({ length: 22 }, (_, n) => ({
      ...emptyItem("hourly"),
      description: n === 0 ? "A long description of the work that wraps onto a second line in the description column" : `Task ${n + 1}`,
      detail: n % 3 === 0 ? "Notes on the task" : "",
      quantity: String((n % 4) + 0.5),
      unitPrice: "110",
    }));
    const original = invoice({ items });
    const read = await roundTrip(original);
    assert.deepEqual(read.warnings, []);
    assert.deepEqual(withoutIds(read.invoice.items), asPrinted(items));
    assert.equal(read.totalCents, computeTotals(original).total);
  });

  it("reads an invoice priced at one flat rate", async () => {
    const original = invoice({
      pricing: "flat",
      flatFee: "7800",
      items: [
        { ...emptyItem(), description: "Discovery", detail: "Interviews\nAudit" },
        { ...emptyItem(), description: "Build", detail: "" },
      ],
    });
    const read = await roundTrip(original);
    assert.deepEqual(read.warnings, []);
    assert.equal(read.invoice.pricing, "flat");
    assert.equal(read.invoice.flatFee, "7800.00");
    assert.deepEqual(
      read.invoice.items.map((i) => [i.description, i.detail]),
      [
        ["Discovery", "Interviews\nAudit"],
        ["Build", ""],
      ],
    );
    assert.equal(read.totalCents, computeTotals(original).total);
  });

  it("reads flat-rate items, US dollars, A4, serif type and no taxes or client", async () => {
    const original = invoice({
      currency: "USD",
      terms: "receipt",
      dueDate: "2026-09-05",
      client: { name: "", contact: "", email: "", phone: "", address: "" },
      taxes: [],
      items: [
        { ...emptyItem("flat"), description: "Logo design", unitPrice: "1200" },
        { ...emptyItem("flat"), description: "Brand guide", unitPrice: "650" },
      ],
    });
    const read = await roundTrip(original, { pageSize: "A4", font: "serif" });
    assert.deepEqual(read.warnings, []);
    assert.equal(read.invoice.currency, "USD");
    assert.equal(read.invoice.terms, "receipt");
    assert.equal(read.invoice.client.name, "");
    assert.deepEqual(read.invoice.taxes, []);
    assert.deepEqual(withoutIds(read.invoice.items), asPrinted(original.items));
    assert.equal(read.totalCents, 185000);
  });

  it("reads an invoice that runs onto a second page", async () => {
    const items = Array.from({ length: 45 }, (_, n) => ({ ...emptyItem("unit"), description: `Part ${n + 1}`, quantity: "3", unitPrice: "12.25" }));
    const original = invoice({ items, notes: "Thanks" });
    const read = await roundTrip(original, { fit: false });
    assert.deepEqual(read.warnings, []);
    assert.equal(read.invoice.items.length, 45);
    assert.equal(read.invoice.items[44].description, "Part 45");
    assert.equal(read.invoice.notes, "Thanks");
    assert.equal(read.totalCents, computeTotals(original).total);
  });
});

/** A PDF's text as if from other software: one run per line, top to bottom. */
function plainPdf(lines: string[]): PdfText {
  return {
    title: "",
    subject: "",
    creator: "Some Other App",
    producer: "",
    pages: [{ width: 612, height: 792, runs: lines.map((str, i) => ({ str, x: 50, y: 60 + i * 14, width: str.length * 5, size: 10 })) }],
  };
}

describe("reading other invoices", () => {
  it("finds the number, dates, client and total", () => {
    const read = readInvoice(
      plainPdf([
        "INVOICE",
        "Invoice #: 2024-017",
        "Invoice Date: March 3, 2024",
        "Due Date: April 2, 2024",
        "Bill To:",
        "Globex Corp",
        "Consulting    $1,000.00",
        "Subtotal    $1,000.00",
        "Tax (5%)    $50.00",
        "Total    $1,050.00",
      ]),
      base,
    );
    assert.equal(read.recognized, false);
    assert.equal(read.invoice.number, "2024-017");
    assert.equal(read.invoice.issueDate, "2024-03-03");
    assert.equal(read.invoice.dueDate, "2024-04-02");
    assert.equal(read.invoice.client.name, "Globex Corp");
    assert.equal(read.totalCents, 105000);
    assert.equal(read.subtotalCents, 100000);
    assert.equal(read.warnings.length, 1);
  });
});

describe("dates and amounts", () => {
  it("reads the ways dates are written", () => {
    assert.equal(findDate("Nov 30, 2026"), "2026-11-30");
    assert.equal(findDate("Sept. 5, 2026"), "2026-09-05");
    assert.equal(findDate("5 September 2026"), "2026-09-05");
    assert.equal(findDate("Due 2026-02-28"), "2026-02-28");
    assert.equal(findDate("Feb 30, 2026"), null);
  });

  it("reads amounts in cents", () => {
    assert.equal(findMoney("$1,155.00"), 115500);
    assert.equal(findMoney("-US$5.5"), -550);
    assert.equal(findMoney("€12"), 1200);
    assert.equal(findMoney("A$1,234.56 AUD"), 123456);
    assert.equal(findMoney("none"), null);
  });
});
