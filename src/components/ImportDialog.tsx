import { useEffect, useId, useRef } from "react";
import { importProblem, type ImportRow } from "../lib/history";
import { currencySymbol } from "../lib/money";
import type { PastInvoice } from "../lib/types";
import { Adorned } from "./fields";

interface Props {
  /** The PDFs being imported, or null when the dialog is closed. */
  rows: ImportRow[] | null;
  history: PastInvoice[];
  importing: boolean;
  onChange: (key: string, patch: Partial<ImportRow>) => void;
  onSetAllPaid: (paid: boolean) => void;
  onCancel: () => void;
  onImport: () => void;
}

/** Reviewing what was read from each PDF before it goes into the history. */
export function ImportDialog({ rows, history, importing, onChange, onSetAllPaid, onCancel, onImport }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const open = rows !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const list = rows ?? [];
  const problems = new Map(list.map((row) => [row.key, importProblem(row, list, history)]));
  const ready = list.filter((row) => row.include && problems.get(row.key) === null).length;
  const reading = list.filter((row) => row.status === "reading").length;

  return (
    <dialog
      ref={ref}
      className="dialog dialog-wide"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!importing) onCancel();
      }}
    >
      <h2 id={titleId}>Import invoices</h2>
      <div className="dialog-body">
        <p>
          Check what was read from each PDF. Invoices past their due date are marked paid on that date; clear it for any
          that are still owed.
        </p>
      </div>

      <div className="import-table-wrap">
        <table className="import-table">
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">Import</span>
              </th>
              <th scope="col">Invoice</th>
              <th scope="col">Client</th>
              <th scope="col">Issued</th>
              <th scope="col">Due</th>
              <th scope="col">Total</th>
              <th scope="col">Paid on</th>
            </tr>
          </thead>
          {list.map((row) => {
            const problem = problems.get(row.key) ?? null;
            const editable = row.status === "read" && !importing;
            const note = problem ?? row.read?.warnings[0] ?? "";
            const tone =
              problem === null ? "warn" : problem === "Already in the history" || row.status === "reading" ? "muted" : "danger";
            const set = (patch: Partial<ImportRow>) => onChange(row.key, patch);
            return (
              <tbody key={row.key} className={problem ? "is-blocked" : undefined}>
                <tr>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Import ${row.fileName}`}
                      checked={row.include && problem === null}
                      disabled={problem !== null || importing}
                      onChange={(e) => set({ include: e.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      aria-label={`Invoice number in ${row.fileName}`}
                      value={row.number}
                      disabled={!editable}
                      onChange={(e) => set({ number: e.target.value })}
                    />
                    <span className="import-file" title={row.fileName}>
                      {row.fileName}
                    </span>
                  </td>
                  <td>
                    <input
                      aria-label={`Client in ${row.fileName}`}
                      placeholder="No client name"
                      value={row.clientName}
                      disabled={!editable}
                      onChange={(e) => set({ clientName: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="date"
                      aria-label={`Issue date in ${row.fileName}`}
                      value={row.issueDate}
                      disabled={!editable}
                      onChange={(e) => set({ issueDate: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="date"
                      aria-label={`Due date in ${row.fileName}`}
                      value={row.dueDate}
                      disabled={!editable}
                      onChange={(e) => set({ dueDate: e.target.value })}
                    />
                  </td>
                  <td>
                    <Adorned prefix={currencySymbol(row.currency)} suffix={row.currency}>
                      <input
                        className="num"
                        inputMode="decimal"
                        aria-label={`Total in ${row.fileName}`}
                        value={row.total}
                        disabled={!editable}
                        onChange={(e) => set({ total: e.target.value })}
                      />
                    </Adorned>
                  </td>
                  <td>
                    <input
                      type="date"
                      aria-label={`Paid on, in ${row.fileName}`}
                      value={row.paidOn}
                      disabled={!editable}
                      onChange={(e) => set({ paidOn: e.target.value })}
                    />
                  </td>
                </tr>
                {note && (
                  <tr className="import-note">
                    <td />
                    <td colSpan={6} className={`import-note-${tone}`}>
                      {note}
                    </td>
                  </tr>
                )}
              </tbody>
            );
          })}
        </table>
      </div>

      <div className="dialog-actions">
        <div className="dialog-actions-start">
          <button type="button" className="text-button" onClick={() => onSetAllPaid(true)} disabled={importing}>
            Mark all paid
          </button>
          <button type="button" className="text-button" onClick={() => onSetAllPaid(false)} disabled={importing}>
            Mark all unpaid
          </button>
        </div>
        <button type="button" className="button" onClick={onCancel} disabled={importing}>
          Cancel
        </button>
        <button type="button" className="button button-primary" onClick={onImport} disabled={ready === 0 || importing || reading > 0}>
          {importing
            ? "Importing…"
            : reading > 0
              ? `Reading ${reading === 1 ? "1 PDF" : `${reading} PDFs`}…`
              : `Import ${ready === 1 ? "1 invoice" : `${ready} invoices`}`}
        </button>
      </div>
    </dialog>
  );
}
