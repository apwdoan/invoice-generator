/**
 * Checks how past invoices are grouped and totalled per client, and how they become new invoices:
 *   npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { saveDraftAndStartNew } from "../src/lib/drafts";
import {
  copyOfPast,
  duplicateIntoEditor,
  groupByClient,
  importProblem,
  paymentStatus,
  pendingImportRow,
  readImportRow,
  recordFor,
  recordForImport,
  sumAmounts,
  type ImportRow,
} from "../src/lib/history";
import type { ImportedInvoice } from "../src/lib/importInvoice";
import { emptyItem, initialState } from "../src/lib/state";
import type { Invoice, PastInvoice } from "../src/lib/types";

const TODAY = "2026-11-30";

let nextId = 1;
function past(fields: Partial<PastInvoice>): PastInvoice {
  return {
    id: nextId++,
    number: "INV-0001",
    clientName: "Northwind",
    clientKey: "northwind",
    issueDate: "2026-11-01",
    dueDate: "2026-12-01",
    currency: "CAD",
    subtotalCents: 10000,
    taxCents: 500,
    totalCents: 10500,
    paidOn: null,
    exportedAt: "2026-11-01T12:00:00Z",
    filePath: null,
    imported: false,
    receiptCount: 0,
    ...fields,
  };
}

function invoiceWithWork(): Invoice {
  const { invoice } = initialState();
  return {
    ...invoice,
    client: { ...invoice.client, name: "  Northwind  " },
    items: [{ ...emptyItem(), description: "Site audit", quantity: "6", unitPrice: "95" }],
  };
}

describe("payment status", () => {
  it("is overdue only after the due date", () => {
    assert.equal(paymentStatus({ paidOn: null, dueDate: "2026-11-30" }, TODAY), "unpaid");
    assert.equal(paymentStatus({ paidOn: null, dueDate: "2026-11-29" }, TODAY), "overdue");
    assert.equal(paymentStatus({ paidOn: "2026-11-02", dueDate: "2026-11-01" }, TODAY), "paid");
    assert.equal(paymentStatus({ paidOn: null, dueDate: "" }, TODAY), "unpaid");
  });
});

describe("grouping by client", () => {
  const entries = [
    past({ number: "INV-0001", issueDate: "2026-09-01", dueDate: "2026-10-01", paidOn: "2026-09-20" }),
    past({ number: "INV-0004", issueDate: "2026-11-01", dueDate: "2026-11-15" }),
    past({ number: "INV-0006", issueDate: "2026-11-20", dueDate: "2026-12-20", clientName: "NorthWind", currency: "USD", totalCents: 30000 }),
    past({ number: "INV-0002", clientName: "Acme", clientKey: "acme", issueDate: "2026-10-01", dueDate: "2026-10-31" }),
    past({ number: "INV-0003", clientName: "", clientKey: "", issueDate: "2026-10-05" }),
  ];
  const clients = groupByClient(entries, TODAY);

  it("sorts clients by name, with invoices that have no client last", () => {
    assert.deepEqual(
      clients.map((c) => c.key),
      ["acme", "northwind", ""],
    );
  });

  it("lists each client's invoices newest first, named as on the latest", () => {
    const northwind = clients[1];
    assert.deepEqual(
      northwind.invoices.map((i) => i.number),
      ["INV-0006", "INV-0004", "INV-0001"],
    );
    assert.equal(northwind.name, "NorthWind");
    assert.equal(northwind.lastIssued, "2026-11-20");
  });

  it("totals billed, paid and outstanding per currency and counts overdue invoices", () => {
    const northwind = clients[1];
    assert.deepEqual(northwind.billed, { CAD: 21000, USD: 30000 });
    assert.deepEqual(northwind.paid, { CAD: 10500 });
    assert.deepEqual(northwind.outstanding, { CAD: 10500, USD: 30000 });
    assert.equal(northwind.overdue, 1);
    assert.deepEqual(sumAmounts(clients.map((c) => c.outstanding)), { CAD: 31500, USD: 30000 });
  });
});

describe("recording and reusing invoices", () => {
  it("records totals in cents and the whole invoice", () => {
    const invoice = invoiceWithWork();
    const record = recordFor(invoice, "C:/Invoices/INV-0001.pdf");
    assert.equal(record.clientName, "Northwind");
    assert.equal(record.subtotalCents, 57000);
    assert.equal(record.taxCents, 2850);
    assert.equal(record.totalCents, 59850);
    assert.deepEqual(JSON.parse(record.invoiceJson), invoice);
  });

  it("copies a past invoice with a new number, today's date and the same terms", () => {
    const old: Invoice = { ...invoiceWithWork(), issueDate: "2026-10-01", dueDate: "2026-10-31", terms: "net", netDays: "30", reference: "PO-7" };
    const copy = copyOfPast(old, "INV-0009", TODAY);
    assert.equal(copy.number, "INV-0009");
    assert.equal(copy.issueDate, TODAY);
    assert.equal(copy.dueDate, "2026-12-30");
    assert.equal(copy.reference, "");
    assert.equal(copy.items[0].description, "Site audit");
    assert.notEqual(copy.items[0].id, old.items[0].id);

    const custom = copyOfPast({ ...old, terms: "custom", dueDate: "2026-10-15" }, "INV-0010", TODAY);
    assert.equal(custom.dueDate, "2026-12-14", "a custom due date keeps its gap from the issue date");
  });

  it("starts the copy in place of a blank invoice, taking its number", () => {
    const state = saveDraftAndStartNew({ ...initialState(), invoice: invoiceWithWork() });
    // The editor now holds a blank INV-0002 and the counter is at 3.
    const next = duplicateIntoEditor({ ...state, drafts: [] }, invoiceWithWork(), undefined, TODAY);
    assert.equal(next.invoice.number, "INV-0002");
    assert.equal(next.settings.nextNumber, 3);
    assert.equal(next.drafts.length, 0);
  });

  it("puts a non-blank invoice in drafts before starting the copy", () => {
    const state = { ...initialState(), invoice: invoiceWithWork() };
    const next = duplicateIntoEditor(state, invoiceWithWork(), undefined, TODAY);
    assert.equal(next.drafts.length, 1);
    assert.equal(next.invoice.number, "INV-0002");
    assert.equal(next.settings.nextNumber, 3);
  });
});

describe("importing old invoices", () => {
  const read: ImportedInvoice = {
    recognized: true,
    invoice: { ...invoiceWithWork(), number: "INV-0003", client: { ...invoiceWithWork().client, name: "Northwind" }, issueDate: "2026-09-01", dueDate: "2026-10-01" },
    subtotalCents: 57000,
    taxCents: 2850,
    totalCents: 59850,
    warnings: [],
  };
  const row = (fields: Partial<ImportRow> = {}): ImportRow => ({
    ...pendingImportRow(`r${nextId++}`, "INV-0003.pdf", "C:/old/INV-0003.pdf"),
    ...readImportRow(read, TODAY),
    ...fields,
  });

  it("takes past-due invoices as paid on their due date", () => {
    assert.equal(row().paidOn, "2026-10-01");
    assert.equal(row(readImportRow({ ...read, invoice: { ...read.invoice, dueDate: "2026-12-15" } }, TODAY)).paidOn, "");
  });

  it("explains what stops a row from being imported", () => {
    const history = [past({ number: "INV-0009", clientName: "Northwind", clientKey: "northwind" })];
    const ok = row();
    assert.equal(importProblem(ok, [ok], history), null);
    assert.equal(importProblem(row({ number: " " }), [], history), "Add the invoice number");
    assert.equal(importProblem(row({ total: "" }), [], history), "Add the total");
    assert.equal(importProblem(row({ number: "INV-0009", clientName: " NORTHWIND " }), [], history), "Already in the history");
    const again = row();
    assert.equal(importProblem(again, [ok, again], history), "The same invoice as another file above");
    assert.equal(importProblem(row({ status: "failed", error: "Not a PDF" }), [], history), "Not a PDF");
  });

  it("records the reviewed details, keeping the printed tax unless the total was changed", () => {
    const record = recordForImport(row({ clientName: "Northwind Traders", number: " INV-0003 " }));
    assert.equal(record.imported, true);
    assert.equal(record.paidOn, "2026-10-01");
    assert.equal(record.number, "INV-0003");
    assert.equal(record.filePath, "C:/old/INV-0003.pdf");
    assert.deepEqual([record.subtotalCents, record.taxCents, record.totalCents], [57000, 2850, 59850]);
    assert.equal(JSON.parse(record.invoiceJson).client.name, "Northwind Traders");

    const edited = recordForImport(row({ total: "1,000", paidOn: "" }));
    assert.deepEqual([edited.subtotalCents, edited.taxCents, edited.totalCents], [100000, 0, 100000]);
    assert.equal(edited.paidOn, null);
  });
});
