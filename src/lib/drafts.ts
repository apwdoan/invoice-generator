import { formatInvoiceNumber, newId, newInvoice } from "./state";
import type { AppState, Draft, Invoice, Settings } from "./types";

/**
 * Saved drafts are invoices put aside to finish later. The invoice in the editor is never
 * one of them: opening a draft takes it out of the list and puts the editor's invoice in
 * its place, so nothing typed is ever lost and no two copies of an invoice drift apart.
 */

/** How an invoice is named in messages: its number, or a stand-in when that was cleared. */
export function invoiceLabel(invoice: Invoice): string {
  return invoice.number.trim() || "Untitled invoice";
}

/** True when nothing has been typed in beyond what a new invoice starts with, so there is nothing worth keeping. */
export function isBlankInvoice(invoice: Invoice): boolean {
  const c = invoice.client;
  const noClient = [c.name, c.contact, c.email, c.phone, c.address].every((v) => v.trim() === "");
  const noItems = invoice.items.every(
    (item) => item.description.trim() === "" && item.detail.trim() === "" && item.unitPrice.trim() === "",
  );
  return noClient && noItems && invoice.reference.trim() === "" && invoice.flatFee.trim() === "";
}

export function draftOf(invoice: Invoice, savedAt: string = new Date().toISOString()): Draft {
  return { id: newId(), savedAt, invoice };
}

/**
 * A blank invoice that is let go hands its number back when it was the latest one given out,
 * so the next new invoice doesn't skip a number. Not if that number is still in use elsewhere.
 */
export function releaseNumber(settings: Settings, discarded: Invoice, inUse: string[]): Settings {
  const last = settings.nextNumber - 1;
  if (last < 1 || discarded.number !== formatInvoiceNumber(settings, last)) return settings;
  if (inUse.includes(discarded.number)) return settings;
  return { ...settings, nextNumber: last };
}

/**
 * Puts an invoice in the editor. The one that was there goes to drafts, or, if nothing
 * was typed into it, is let go along with its number.
 */
export function replaceInEditor(state: AppState, invoice: Invoice, savedAt?: string): AppState {
  if (isBlankInvoice(state.invoice)) {
    const inUse = [invoice.number, ...state.drafts.map((d) => d.invoice.number)];
    return { ...state, invoice, settings: releaseNumber(state.settings, state.invoice, inUse) };
  }
  return { ...state, invoice, drafts: [draftOf(state.invoice, savedAt), ...state.drafts] };
}

/** Starts a new invoice, first putting the current one in drafts unless it is blank. */
export function saveDraftAndStartNew(state: AppState, savedAt?: string): AppState {
  const keep = !isBlankInvoice(state.invoice);
  return {
    ...state,
    drafts: keep ? [draftOf(state.invoice, savedAt), ...state.drafts] : state.drafts,
    invoice: newInvoice(state.profile, state.settings, state.invoice),
    settings: { ...state.settings, nextNumber: state.settings.nextNumber + 1 },
  };
}

/** Moves a draft into the editor, swapping it with the invoice that was there (see `replaceInEditor`). */
export function openDraft(state: AppState, id: string, savedAt?: string): AppState {
  const draft = state.drafts.find((d) => d.id === id);
  if (!draft) return state;
  return replaceInEditor({ ...state, drafts: state.drafts.filter((d) => d.id !== id) }, draft.invoice, savedAt);
}

export function deleteDraft(state: AppState, id: string): AppState {
  return { ...state, drafts: state.drafts.filter((d) => d.id !== id) };
}
