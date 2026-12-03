import { useId, useState } from "react";
import { formatDate, todayIso } from "../lib/dates";
import { amountList, paymentStatus, sumAmounts, type Amounts, type ClientHistory } from "../lib/history";
import { formatMoney } from "../lib/money";
import type { PastInvoice } from "../lib/types";
import { CopyIcon, EditIcon, FileIcon, IconButton, PaperclipIcon, RemoveIcon, Section } from "./fields";

/** Amounts in each currency, e.g. "$1,200.00 CAD + $300.00 USD". Nothing owing reads as zero. */
export function AmountsText({ amounts, currency = "CAD" }: { amounts: Amounts; currency?: string }) {
  const list = amountList(amounts);
  if (list.length === 0) return <>{`${formatMoney(0, currency)} ${currency}`}</>;
  return <>{list.map((a) => `${formatMoney(a.cents, a.currency)} ${a.currency}`).join(" + ")}</>;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function clientName(client: ClientHistory): string {
  return client.name || "No client name";
}

/** The client list, beside the editor. */
export function ClientList({
  clients,
  loading,
  error,
  selected,
  onSelect,
  onImport,
}: {
  clients: ClientHistory[];
  loading: boolean;
  error: string | null;
  selected: string | null;
  onSelect: (key: string) => void;
  /** Reads invoices made before the history existed from their PDFs. */
  onImport: () => void;
}) {
  const [query, setQuery] = useState("");
  const searchId = useId();
  const q = query.trim().toLowerCase();
  const shown = q
    ? clients.filter((c) => c.name.toLowerCase().includes(q) || c.invoices.some((i) => i.number.toLowerCase().includes(q)))
    : clients;
  const invoices = clients.reduce((n, c) => n + c.invoices.length, 0);
  const overdue = clients.reduce((n, c) => n + c.overdue, 0);

  return (
    <Section title="Clients" aside={invoices > 0 && <span className="hint">{plural(invoices, "invoice")}</span>}>
      <p className="hint">
        Every invoice you export is recorded here under its client, so you can see what each one has been billed and what's
        still owed. Invoices from before can be imported from their PDFs.
      </p>
      <div>
        <button type="button" className="button button-small" onClick={onImport}>
          Import PDFs…
        </button>
      </div>
      {error && <p className="callout">The invoice history couldn't be loaded: {error}</p>}

      {clients.length > 0 && (
        <dl className="history-overview">
          <div>
            <dt>Outstanding</dt>
            <dd>
              <AmountsText amounts={sumAmounts(clients.map((c) => c.outstanding))} />
            </dd>
          </div>
          <div>
            <dt>Overdue</dt>
            <dd className={overdue > 0 ? "is-overdue" : undefined}>{overdue > 0 ? plural(overdue, "invoice") : "None"}</dd>
          </div>
        </dl>
      )}

      {clients.length > 5 && (
        <div className="field">
          <label htmlFor={searchId} className="visually-hidden">
            Find a client
          </label>
          <input
            id={searchId}
            type="search"
            placeholder="Find a client or invoice number"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      {loading ? (
        <p className="hint">Loading past invoices…</p>
      ) : clients.length === 0 ? (
        <p className="drafts-empty">
          No past invoices yet. Export an invoice, or import ones you made before, and it's recorded here under its client.
        </p>
      ) : shown.length === 0 ? (
        <p className="hint">No clients or invoice numbers match “{query.trim()}”.</p>
      ) : (
        <ul className="client-list">
          {shown.map((client) => (
            <li key={client.key}>
              <button
                type="button"
                className="client-row"
                aria-current={client.key === selected ? "true" : undefined}
                onClick={() => onSelect(client.key)}
              >
                <span className={client.name ? "client-row-name" : "client-row-name is-empty"}>{clientName(client)}</span>
                <span className="client-row-owing">
                  {amountList(client.outstanding).length > 0 ? <AmountsText amounts={client.outstanding} /> : "Paid up"}
                </span>
                <span className="client-row-meta">
                  {plural(client.invoices.length, "invoice")}
                  {client.lastIssued && `, latest ${formatDate(client.lastIssued)}`}
                </span>
                <span className="client-row-status">{client.overdue > 0 && `${client.overdue} overdue`}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Status({ entry, today }: { entry: PastInvoice; today: string }) {
  const status = paymentStatus(entry, today);
  if (status === "paid") return <span className="status status-paid">Paid {formatDate(entry.paidOn ?? "")}</span>;
  if (status === "overdue") return <span className="status status-overdue">Overdue</span>;
  return <span className="status status-unpaid">Unpaid</span>;
}

/** One client's invoices, on the desk. */
export function ClientInvoices({
  client,
  canOpenFiles,
  onSetPaid,
  onOpen,
  onDuplicate,
  onShowPdf,
  onDelete,
  onReceipts,
}: {
  client: ClientHistory | null;
  /** PDFs can only be opened in the desktop app. */
  canOpenFiles: boolean;
  onSetPaid: (entry: PastInvoice, paid: boolean) => void;
  onOpen: (entry: PastInvoice) => void;
  onDuplicate: (entry: PastInvoice) => void;
  onShowPdf: (entry: PastInvoice) => void;
  onDelete: (entry: PastInvoice) => void;
  /** Shows the payment receipts attached to an invoice, to add or open them. */
  onReceipts: (entry: PastInvoice) => void;
}) {
  const today = todayIso();

  if (!client) {
    return (
      <div className="history-frame">
        <article className="history-sheet history-empty">
          <p className="eyebrow">Invoice history</p>
          <p className="hero-empty">
            Export an invoice to start a client's history, or import the PDFs of invoices you made before.
          </p>
        </article>
      </div>
    );
  }

  return (
    <div className="history-frame">
      <article className="history-sheet">
        <header className="history-head">
          <div>
            <p className="eyebrow">Client</p>
            <h2 className={client.name ? "history-client" : "history-client is-empty"}>{clientName(client)}</h2>
            <p className="hint">
              {plural(client.invoices.length, "invoice")}
              {client.lastIssued && `, the latest issued ${formatDate(client.lastIssued)}`}
            </p>
          </div>
          <dl className="history-kpis">
            <div>
              <dt>Billed</dt>
              <dd>
                <AmountsText amounts={client.billed} />
              </dd>
            </div>
            <div>
              <dt>Paid</dt>
              <dd>
                <AmountsText amounts={client.paid} />
              </dd>
            </div>
            <div>
              <dt>Outstanding</dt>
              <dd className={client.overdue > 0 ? "is-overdue" : undefined}>
                <AmountsText amounts={client.outstanding} />
                {client.overdue > 0 && <span className="kpi-aside"> {client.overdue} overdue</span>}
              </dd>
            </div>
          </dl>
        </header>

        <table className="history-table">
          <thead>
            <tr>
              <th scope="col">Invoice</th>
              <th scope="col">Due</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {client.invoices.map((entry) => {
              const label = entry.number || "Untitled invoice";
              const paid = entry.paidOn != null;
              return (
                <tr key={entry.id}>
                  <th scope="row">
                    <span className="history-number">{label}</span>
                    <span className="history-date">
                      Issued {formatDate(entry.issueDate) || "without a date"}
                      {entry.imported && <span title="Read from a PDF made before the history existed">, imported</span>}
                    </span>
                  </th>
                  <td>{formatDate(entry.dueDate)}</td>
                  <td className="num">
                    {formatMoney(entry.totalCents, entry.currency)} <span className="history-currency">{entry.currency}</span>
                  </td>
                  <td>
                    <div className="history-status">
                      <Status entry={entry} today={today} />
                      {(paid || entry.receiptCount > 0) && (
                        <button
                          type="button"
                          className={entry.receiptCount > 0 ? "receipt-button has-receipts" : "receipt-button"}
                          aria-label={
                            entry.receiptCount > 0
                              ? `${plural(entry.receiptCount, "receipt")} for ${label}`
                              : `Attach a payment receipt to ${label}`
                          }
                          title={entry.receiptCount > 0 ? plural(entry.receiptCount, "receipt") : "Attach a payment receipt"}
                          onClick={() => onReceipts(entry)}
                        >
                          <PaperclipIcon />
                          {entry.receiptCount > 0 && <span>{entry.receiptCount}</span>}
                        </button>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="history-actions">
                      {paid ? (
                        <button type="button" className="text-button" onClick={() => onSetPaid(entry, false)}>
                          Mark unpaid
                        </button>
                      ) : (
                        <button type="button" className="button button-small" onClick={() => onSetPaid(entry, true)}>
                          Mark paid
                        </button>
                      )}
                      <IconButton label={`Start a new invoice from ${label}`} onClick={() => onDuplicate(entry)}>
                        <CopyIcon />
                      </IconButton>
                      <IconButton label={`Open ${label} in the editor`} onClick={() => onOpen(entry)}>
                        <EditIcon />
                      </IconButton>
                      {canOpenFiles && entry.filePath && (
                        <IconButton label={`Open the PDF of ${label}`} onClick={() => onShowPdf(entry)}>
                          <FileIcon />
                        </IconButton>
                      )}
                      <IconButton label={`Remove ${label} from the history`} onClick={() => onDelete(entry)}>
                        <RemoveIcon />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </article>
    </div>
  );
}
