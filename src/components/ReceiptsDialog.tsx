import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from "react";
import { formatDate } from "../lib/dates";
import { formatMoney } from "../lib/money";
import { addReceipt, deleteReceipt, listReceipts, openReceipt, readReceipt, revealReceipt } from "../lib/native";
import {
  canPreview,
  extensionOf,
  formatAdded,
  formatSize,
  pastedName,
  RECEIPT_ACCEPT,
  receiptProblem,
} from "../lib/receipts";
import type { PastInvoice, Receipt } from "../lib/types";
import { FileIcon, IconButton, RemoveIcon } from "./fields";

interface Props {
  /** The invoice whose receipts are shown, or null when the dialog is closed. */
  invoice: PastInvoice | null;
  /** Receipts open in the system's apps, and Show in folder works, only in the desktop app. */
  inDesktopApp: boolean;
  onClose: () => void;
  /** Receipts were added or removed, so counts shown elsewhere are out of date. */
  onChanged: () => void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const pasteKeys = typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac") ? "⌘V" : "Ctrl+V";

/** Proof of payment for one invoice: add by choosing, dropping or pasting, then open, show or remove. */
export function ReceiptsDialog({ invoice, inDesktopApp, onClose, onChanged }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const open = invoice !== null;
  const invoiceId = invoice?.id ?? null;
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [adding, setAdding] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  // Picture previews as object URLs, freed when the dialog closes.
  const previews = useRef(new Map<number, string>());
  const [, setPreviewCount] = useState(0);
  const session = useRef(0);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const reload = useCallback(async () => {
    if (invoiceId === null) return;
    try {
      setReceipts(await listReceipts(invoiceId));
    } catch (err) {
      setReceipts([]);
      setProblems([`The receipts couldn't be loaded: ${errorText(err)}`]);
    }
  }, [invoiceId]);

  // Start fresh for each invoice; let go of the previous one's previews.
  useEffect(() => {
    session.current++;
    for (const url of previews.current.values()) if (url) URL.revokeObjectURL(url);
    previews.current.clear();
    setReceipts(null);
    setProblems([]);
    setConfirming(null);
    setDragging(false);
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!receipts) return;
    const current = session.current;
    for (const receipt of receipts) {
      if (!canPreview(receipt.kind) || previews.current.has(receipt.id)) continue;
      previews.current.set(receipt.id, "");
      readReceipt(receipt.id)
        .then((bytes) => {
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: receipt.kind }));
          if (session.current !== current) return URL.revokeObjectURL(url);
          previews.current.set(receipt.id, url);
          setPreviewCount((n) => n + 1);
        })
        .catch(() => previews.current.delete(receipt.id));
    }
  }, [receipts]);

  const add = useCallback(
    async (files: File[]) => {
      if (invoiceId === null || files.length === 0) return;
      const failed: string[] = [];
      const when = new Date();
      setAdding((n) => n + files.length);
      for (const file of files) {
        const name = pastedName(file, when);
        try {
          const problem = receiptProblem(name, file.size);
          if (problem) throw new Error(problem);
          await addReceipt(invoiceId, name, new Uint8Array(await file.arrayBuffer()));
        } catch (err) {
          failed.push(errorText(err));
        } finally {
          setAdding((n) => n - 1);
        }
      }
      setProblems(failed);
      await reload();
      onChanged();
    },
    [invoiceId, reload, onChanged],
  );

  // A screenshot copied to the clipboard (Win+Shift+S, ⌘⇧4 with Control) can be pasted straight in.
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  }, [add]);
  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (files.length === 0) return;
      e.preventDefault();
      void addRef.current(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [open]);

  const act = (action: () => Promise<void>) => {
    action().catch((err) => setProblems([errorText(err)]));
  };

  const remove = (receipt: Receipt) =>
    act(async () => {
      setConfirming(null);
      await deleteReceipt(receipt.id);
      const url = previews.current.get(receipt.id);
      if (url) URL.revokeObjectURL(url);
      previews.current.delete(receipt.id);
      await reload();
      onChanged();
    });

  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");

  return (
    <dialog
      ref={ref}
      className="dialog dialog-receipts"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDragging(false);
        void add([...e.dataTransfer.files]);
      }}
    >
      <h2 id={titleId}>Receipts for {invoice?.number || "this invoice"}</h2>
      {invoice && (
        <p className="receipts-for">
          {invoice.clientName || "No client name"} · {formatMoney(invoice.totalCents, invoice.currency)} {invoice.currency} ·{" "}
          {invoice.paidOn ? `Paid ${formatDate(invoice.paidOn)}` : "Not marked paid"}
        </p>
      )}

      <div className={`receipt-drop${dragging ? " is-dragging" : ""}`}>
        <p>
          Drop screenshots or documents here, paste a screenshot with {pasteKeys}, or{" "}
          <button type="button" className="inline-link" onClick={() => fileInput.current?.click()}>
            choose files
          </button>
          .
        </p>
        <p className="hint">Pictures, PDFs, and Word, Excel, text or email files, up to 25 MB each.</p>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          accept={RECEIPT_ACCEPT}
          onChange={(e) => {
            void add([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>

      {problems.length > 0 && (
        <div className="callout callout-danger" role="alert">
          {problems.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
      )}

      {receipts === null ? (
        <p className="hint">Loading receipts…</p>
      ) : receipts.length === 0 && adding === 0 ? (
        <p className="receipts-empty">No receipts attached yet.</p>
      ) : (
        <ul className="receipt-list">
          {receipts.map((receipt) => {
            const preview = previews.current.get(receipt.id);
            const ext = extensionOf(receipt.fileName).toUpperCase();
            return (
              <li key={receipt.id} className="receipt">
                <button
                  type="button"
                  className="receipt-thumb"
                  aria-label={`Open ${receipt.fileName}`}
                  title={`Open ${receipt.fileName}`}
                  onClick={() => act(() => openReceipt(receipt.id))}
                >
                  {preview ? (
                    <img src={preview} alt="" />
                  ) : (
                    <span className="receipt-type">
                      <FileIcon />
                      {ext}
                    </span>
                  )}
                </button>
                <div className="receipt-info">
                  <span className="receipt-name" title={receipt.fileName}>
                    {receipt.fileName}
                  </span>
                  <span className="hint">
                    {formatSize(receipt.size)}, added {formatAdded(receipt.addedAt)}
                  </span>
                </div>
                {confirming === receipt.id ? (
                  <div className="receipt-actions">
                    <span className="hint">Remove this receipt?</span>
                    <button type="button" className="text-button text-button-danger" onClick={() => remove(receipt)}>
                      Remove
                    </button>
                    <button type="button" className="text-button" onClick={() => setConfirming(null)}>
                      Keep
                    </button>
                  </div>
                ) : (
                  <div className="receipt-actions">
                    <button type="button" className="text-button" onClick={() => act(() => openReceipt(receipt.id))}>
                      Open
                    </button>
                    {inDesktopApp && (
                      <button type="button" className="text-button" onClick={() => act(() => revealReceipt(receipt.id))}>
                        Show in folder
                      </button>
                    )}
                    <IconButton label={`Remove ${receipt.fileName}`} onClick={() => setConfirming(receipt.id)}>
                      <RemoveIcon />
                    </IconButton>
                  </div>
                )}
              </li>
            );
          })}
          {adding > 0 && (
            <li className="receipt receipt-adding">
              <span className="hint">Attaching {adding === 1 ? "1 file" : `${adding} files`}…</span>
            </li>
          )}
        </ul>
      )}

      <div className="dialog-actions">
        <button type="button" className="button button-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
}
