/**
 * Checks saving, opening and deleting drafts, and loading saves with and without them:
 *   npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deleteDraft, isBlankInvoice, openDraft, saveDraftAndStartNew } from "../src/lib/drafts";
import { emptyItem, hydrate, initialState } from "../src/lib/state";
import type { AppState } from "../src/lib/types";

const SAVED_AT = "2026-11-30T21:00:00.000Z";

/** A fresh state whose invoice has a client and two line items. */
function withWork(): AppState {
  const state = initialState();
  return {
    ...state,
    invoice: {
      ...state.invoice,
      client: { ...state.invoice.client, name: "Northwind" },
      items: [
        { ...emptyItem(), description: "Site audit", quantity: "6", unitPrice: "95.00" },
        { ...emptyItem("flat"), description: "Report", detail: "Findings\nFixes", unitPrice: "250.00" },
      ],
    },
  };
}

describe("drafts", () => {
  it("treats a new invoice as blank and one with a client or an item as not", () => {
    const state = initialState();
    assert.equal(isBlankInvoice(state.invoice), true);
    assert.equal(isBlankInvoice(withWork().invoice), false);
    assert.equal(isBlankInvoice({ ...state.invoice, items: [{ ...emptyItem(), unitPrice: "40" }] }), false);
  });

  it("keeps the invoice, line items and all, when starting a new one", () => {
    const before = withWork();
    const after = saveDraftAndStartNew(before, SAVED_AT);
    assert.equal(after.drafts.length, 1);
    assert.deepEqual(after.drafts[0].invoice, before.invoice);
    assert.equal(after.drafts[0].savedAt, SAVED_AT);
    assert.equal(after.invoice.number, "INV-0002");
    assert.equal(after.invoice.items.length, 1);
    assert.equal(after.settings.nextNumber, before.settings.nextNumber + 1);
  });

  it("doesn't keep a blank invoice", () => {
    const after = saveDraftAndStartNew(initialState());
    assert.equal(after.drafts.length, 0);
  });

  it("swaps a draft with the invoice in the editor", () => {
    const first = saveDraftAndStartNew(withWork(), SAVED_AT);
    const draftId = first.drafts[0].id;
    // Work on the second invoice, then go back to the first.
    const second = { ...first, invoice: { ...first.invoice, client: { ...first.invoice.client, name: "Contoso" } } };
    const after = openDraft(second, draftId, SAVED_AT);
    assert.equal(after.invoice.number, "INV-0001");
    assert.equal(after.invoice.items[0].description, "Site audit");
    assert.deepEqual(
      after.drafts.map((d) => d.invoice.client.name),
      ["Contoso"],
    );
    assert.equal(after.settings.nextNumber, second.settings.nextNumber);
  });

  it("lets a blank invoice go and hands its number back when opening a draft", () => {
    const first = saveDraftAndStartNew(withWork(), SAVED_AT);
    assert.equal(first.invoice.number, "INV-0002");
    const after = openDraft(first, first.drafts[0].id);
    assert.equal(after.drafts.length, 0);
    assert.equal(after.invoice.number, "INV-0001");
    assert.equal(after.settings.nextNumber, 2);
    // So the next new invoice is INV-0002 again rather than skipping to INV-0003.
    assert.equal(saveDraftAndStartNew(after).invoice.number, "INV-0002");
  });

  it("keeps the counter when the blank invoice's number isn't the latest", () => {
    const first = saveDraftAndStartNew(withWork(), SAVED_AT);
    const renumbered = { ...first, invoice: { ...first.invoice, number: "INV-0099" } };
    const after = openDraft(renumbered, first.drafts[0].id);
    assert.equal(after.settings.nextNumber, first.settings.nextNumber);
  });

  it("ignores an unknown draft and deletes by id", () => {
    const state = saveDraftAndStartNew(withWork(), SAVED_AT);
    assert.equal(openDraft(state, "missing"), state);
    assert.equal(deleteDraft(state, state.drafts[0].id).drafts.length, 0);
  });
});

describe("loading drafts", () => {
  it("round-trips drafts through a save file", () => {
    const state = saveDraftAndStartNew(withWork(), SAVED_AT);
    const loaded = hydrate(JSON.parse(JSON.stringify(state)));
    assert.deepEqual(loaded.drafts, state.drafts);
  });

  it("gives saves from before drafts an empty list", () => {
    const { drafts: _, ...old } = withWork();
    assert.deepEqual(hydrate(JSON.parse(JSON.stringify(old))).drafts, []);
  });

  it("brings old invoices in drafts up to date like the one in the editor", () => {
    const loaded = hydrate({
      version: 2,
      drafts: [
        { id: "a", savedAt: SAVED_AT, invoice: { number: "INV-0007", terms: "net45", items: [{ description: "Old item", quantity: "2", unitPrice: "10" }] } },
        { id: "a", savedAt: SAVED_AT, invoice: { number: "INV-0008" } },
        { id: "b", savedAt: SAVED_AT },
        "junk",
      ],
    });
    assert.equal(loaded.drafts.length, 2);
    const [old, second] = loaded.drafts;
    assert.equal(old.invoice.terms, "net");
    assert.equal(old.invoice.netDays, "45");
    assert.equal(old.invoice.items[0].billing, "unit");
    assert.equal(old.invoice.client.name, "");
    assert.notEqual(second.id, "a", "a repeated id is replaced");
  });
});
