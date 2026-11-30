import type { ReactNode } from "react";
import { invoiceLabel, isBlankInvoice } from "../lib/drafts";
import { billableItems, computeTotals, formatMoney, lineCents } from "../lib/money";
import type { Draft, Invoice } from "../lib/types";
import { IconButton, RemoveIcon, Section } from "./fields";

/** Line items listed on each card before the rest are counted instead. */
const ITEMS_SHOWN = 4;

interface Props {
  invoice: Invoice;
  drafts: Draft[];
  onSaveAndStartNew: () => void;
  onOpen: (id: string) => void;
  onDelete: (draft: Draft) => void;
}

const sameYearFormat = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric" });
const otherYearFormat = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-CA", { hour: "numeric", minute: "2-digit" });

/** "today at 3:16 p.m.", "Nov 28 at 9:05 a.m." or "Dec 3, 2025 at 4:40 p.m.". */
function savedWhen(iso: string): string {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "earlier";
  const now = new Date();
  const day =
    date.toDateString() === now.toDateString()
      ? "today"
      : (date.getFullYear() === now.getFullYear() ? sameYearFormat : otherYearFormat).format(date);
  return `${day} at ${timeFormat.format(date)}`;
}

/** An item's name on a card: its description, or the first line of its details. */
function itemName(item: Invoice["items"][number]): string {
  return item.description.trim() || item.detail.trim().split("\n")[0] || "Untitled item";
}

/** One invoice at a glance: number, client, total, and the line items it holds. */
function InvoiceCard({ invoice, meta, actions }: { invoice: Invoice; meta: ReactNode; actions?: ReactNode }) {
  const totals = computeTotals(invoice);
  const items = billableItems(invoice);
  const shown = items.slice(0, ITEMS_SHOWN);
  const more = items.length - shown.length;
  const perItem = invoice.pricing === "items";
  const client = invoice.client.name.trim();

  return (
    <article className="draft">
      <div className="draft-head">
        <div className="draft-title">
          <span className="draft-number">{invoiceLabel(invoice)}</span>
          <span className={client ? "draft-client" : "draft-client is-empty"}>{client || "No client yet"}</span>
        </div>
        <span className="draft-total">
          {formatMoney(totals.total, invoice.currency)} {invoice.currency}
        </span>
      </div>
      {shown.length > 0 ? (
        <ul className="draft-items" aria-label="Line items">
          {shown.map((item) => (
            <li key={item.id}>
              <span className="draft-item-name">{itemName(item)}</span>
              {perItem && <span className="num">{formatMoney(lineCents(item), invoice.currency)}</span>}
            </li>
          ))}
          {more > 0 && (
            <li className="draft-more">
              and {more} more {more === 1 ? "item" : "items"}
            </li>
          )}
        </ul>
      ) : (
        <p className="draft-empty">No line items yet</p>
      )}
      <div className="draft-foot">
        <span className="hint">{meta}</span>
        {actions && <div className="draft-actions">{actions}</div>}
      </div>
    </article>
  );
}

export function DraftsPanel({ invoice, drafts, onSaveAndStartNew, onOpen, onDelete }: Props) {
  const blank = isBlankInvoice(invoice);

  return (
    <>
      <Section title="In the editor">
        <p className="hint">
          Put this invoice aside with its client and line items, and start the next one. Opening a draft swaps it with
          whatever is in the editor, so nothing you've typed is lost.
        </p>
        <InvoiceCard
          invoice={invoice}
          meta={blank ? "Nothing to save yet" : "Being edited"}
          actions={
            <button type="button" className="button button-small" onClick={onSaveAndStartNew} disabled={blank}>
              Save as draft and start new
            </button>
          }
        />
      </Section>

      <Section
        title="Saved drafts"
        aside={drafts.length > 0 && <span className="hint">{drafts.length === 1 ? "1 draft" : `${drafts.length} drafts`}</span>}
      >
        {drafts.length === 0 ? (
          <p className="drafts-empty">
            No drafts yet. Invoices you save as drafts wait here, line items and all, until you open them again.
          </p>
        ) : (
          <ul className="drafts">
            {drafts.map((draft) => (
              <li key={draft.id}>
                <InvoiceCard
                  invoice={draft.invoice}
                  meta={`Saved ${savedWhen(draft.savedAt)}`}
                  actions={
                    <>
                      <IconButton label={`Delete draft ${invoiceLabel(draft.invoice)}`} onClick={() => onDelete(draft)}>
                        <RemoveIcon />
                      </IconButton>
                      <button type="button" className="button button-small" onClick={() => onOpen(draft.id)}>
                        Open
                      </button>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
