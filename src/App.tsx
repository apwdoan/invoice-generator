import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppearanceButton } from "./components/AppearanceButton";
import { BrandingForm } from "./components/BrandingForm";
import { ClientInvoices, ClientList } from "./components/ClientHistory";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ImportDialog } from "./components/ImportDialog";
import { ReceiptsDialog } from "./components/ReceiptsDialog";
import { DraftsPanel } from "./components/DraftsPanel";
import { InvoiceForm } from "./components/InvoiceForm";
import { PdfPreview } from "./components/PdfPreview";
import { TaxForm } from "./components/TaxForm";
import { TaxSummary } from "./components/TaxSummary";
import { applyAppearance } from "./lib/appearance";
import { todayIso } from "./lib/dates";
import { deleteDraft, invoiceLabel, isBlankInvoice, openDraft, replaceInEditor, saveDraftAndStartNew } from "./lib/drafts";
import {
  clientKey,
  duplicateIntoEditor,
  groupByClient,
  importProblem,
  pendingImportRow,
  readImportRow,
  recordFor,
  recordForImport,
  type ImportRow,
} from "./lib/history";
import { readInvoice } from "./lib/importInvoice";
import { computeTotals, formatMoney } from "./lib/money";
import {
  deletePastInvoice,
  exportPdf,
  fileNameOf,
  getPastInvoice,
  inDesktopApp,
  listPastInvoices,
  loadState,
  openExported,
  pickInvoicePdfs,
  recordInvoice,
  revealExported,
  safeFileName,
  saveState,
  setInvoicePaid,
} from "./lib/native";
import { hydrate, hydrateInvoice, initialState, newInvoice, rememberClient } from "./lib/state";
import { TAX_YEARS } from "./lib/taxRates";
import { estimateFor } from "./lib/taxSettings";
import type { AppState, BusinessProfile, Draft, Invoice, PageSize, PastInvoice, Settings, TaxSettings } from "./lib/types";
import { extractPdfText } from "./pdf/pdfText";
import "./pdf/pdfWorker";
import { renderInvoicePdf } from "./pdf/render";

type Tab = "invoice" | "drafts" | "clients" | "branding" | "tax";
type SaveStatus = "idle" | "saving" | "saved" | "error";
type Notice =
  | { kind: "exported"; path: string }
  | { kind: "error" | "info"; message: string }
  // An invoice was just marked paid, so attaching its receipt is offered.
  | { kind: "paid"; message: string; entry: PastInvoice };

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [tab, setTab] = useState<Tab>("invoice");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // The preview's page count, and how much its content was shrunk to fit one page, if at all.
  const [layout, setLayout] = useState({ pages: 1, scale: 1, tooLong: false });
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const [deleting, setDeleting] = useState<Draft | null>(null);
  // Past invoices from the history database; null until loaded.
  const [history, setHistory] = useState<PastInvoice[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedClient, setSelectedClient] = useState<string | null>(null);
  const [removingPast, setRemovingPast] = useState<PastInvoice | null>(null);
  // The past invoice whose payment receipts are open, if any.
  const [receiptsFor, setReceiptsFor] = useState<PastInvoice | null>(null);
  // PDFs being imported and reviewed; null when the import dialog is closed.
  const [importRows, setImportRows] = useState<ImportRow[] | null>(null);
  const [importing, setImporting] = useState(false);
  // Bumped when an import starts or is cancelled, so a cancelled one stops reading files.
  const importRun = useRef(0);
  const loaded = useRef(false);
  const editorScroll = useRef<HTMLDivElement>(null);
  // The latest state, for handlers that finish after an await.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Load saved data once.
  useEffect(() => {
    loadState()
      .then((json) => setState(json ? hydrate(JSON.parse(json)) : initialState()))
      .catch((err) => {
        setState(initialState());
        setNotice({ kind: "error", message: `Saved data could not be loaded: ${errorText(err)}` });
      });
  }, []);

  const refreshHistory = useCallback(
    () =>
      listPastInvoices()
        .then((list) => {
          setHistory(list);
          setHistoryError(null);
        })
        .catch((err) => {
          setHistory((h) => h ?? []);
          setHistoryError(errorText(err));
        }),
    [],
  );

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  // Autosave shortly after each change.
  useEffect(() => {
    if (!state) return;
    if (!loaded.current) {
      loaded.current = true;
      return;
    }
    setSaveStatus("saving");
    const timer = setTimeout(() => {
      saveState(JSON.stringify(state))
        .then(() => setSaveStatus("saved"))
        .catch(() => setSaveStatus("error"));
    }, 300);
    return () => clearTimeout(timer);
  }, [state]);

  // Apply the light, dark or system theme whenever the setting changes.
  const appearance = state?.settings.appearance;
  useEffect(() => {
    if (appearance) applyAppearance(appearance);
  }, [appearance]);

  // Re-render the PDF preview after edits settle.
  const profile = state?.profile;
  const invoice = state?.invoice;
  const pageSize = state?.settings.pageSize;
  const fitOnePage = state?.settings.fitOnePage;
  useEffect(() => {
    if (!profile || !invoice || !pageSize) return;
    // Aborting also stops a fit-to-one-page search that a newer edit has made pointless.
    const controller = new AbortController();
    const timer = setTimeout(() => {
      renderInvoicePdf({ profile, invoice, pageSize }, { fitOnePage, signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          setPreviewBytes(result.bytes);
          setLayout({ pages: result.pages, scale: result.scale, tooLong: result.tooLong });
          setPreviewError(null);
        })
        .catch((err) => !controller.signal.aborted && setPreviewError(errorText(err)));
    }, 180);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [profile, invoice, pageSize, fitOnePage]);

  const updateInvoice = useCallback((next: Invoice) => setState((s) => (s ? { ...s, invoice: next } : s)), []);
  const updateProfile = useCallback(
    (patch: Partial<BusinessProfile>) => setState((s) => (s ? { ...s, profile: { ...s.profile, ...patch } } : s)),
    [],
  );
  const updateSettings = useCallback(
    (patch: Partial<Settings>) => setState((s) => (s ? { ...s, settings: { ...s.settings, ...patch } } : s)),
    [],
  );
  const updateTax = useCallback(
    (patch: Partial<TaxSettings>) => setState((s) => (s ? { ...s, tax: { ...s.tax, ...patch } } : s)),
    [],
  );
  const onPreviewError = useCallback((message: string) => setPreviewError(message), []);

  const totals = useMemo(() => (invoice ? computeTotals(invoice) : null), [invoice]);
  const clients = useMemo(() => groupByClient(history ?? []), [history]);
  const shownClient = clients.find((c) => c.key === selectedClient) ?? clients[0] ?? null;
  const taxSettings = state?.tax;
  const estimate = useMemo(() => (taxSettings ? estimateFor(taxSettings) : null), [taxSettings]);

  const handleExport = useCallback(async () => {
    if (!state || exporting) return;
    setExporting(true);
    setNotice(null);
    try {
      const { bytes } = await renderInvoicePdf(
        { profile: state.profile, invoice: state.invoice, pageSize: state.settings.pageSize },
        { fitOnePage: state.settings.fitOnePage },
      );
      const name = safeFileName(`${state.invoice.number} ${state.invoice.client.name}`);
      const path = await exportPdf(bytes, name);
      if (path) {
        setNotice({ kind: "exported", path });
        setState((s) => (s ? { ...s, clients: rememberClient(s.clients, s.invoice.client) } : s));
        try {
          await recordInvoice(recordFor(state.invoice, path));
          void refreshHistory();
        } catch (err) {
          setNotice({
            kind: "error",
            message: `${fileNameOf(path)} was exported, but couldn't be added to the client's history: ${errorText(err)}`,
          });
        }
      }
    } catch (err) {
      setNotice({ kind: "error", message: `The PDF was not saved: ${errorText(err)}` });
    } finally {
      setExporting(false);
    }
  }, [state, exporting, refreshHistory]);

  // Cmd/Ctrl+E exports.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
        e.preventDefault();
        void handleExport();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleExport]);

  const runFileAction = (action: (path: string) => Promise<void>, path: string) => {
    action(path).catch((err) => setNotice({ kind: "error", message: `Could not open ${fileNameOf(path)}: ${errorText(err)}` }));
  };

  const showInvoiceTab = () => {
    setTab("invoice");
    editorScroll.current?.scrollTo({ top: 0 });
  };

  /** Starts the next invoice, keeping the current one in Saved drafts when asked to (and it isn't blank). */
  const startNewInvoice = (keepAsDraft: boolean) => {
    const kept = state && keepAsDraft && !isBlankInvoice(state.invoice) ? invoiceLabel(state.invoice) : null;
    setState((s) => {
      if (!s) return s;
      if (keepAsDraft) return saveDraftAndStartNew(s);
      return {
        ...s,
        invoice: newInvoice(s.profile, s.settings, s.invoice),
        settings: { ...s.settings, nextNumber: s.settings.nextNumber + 1 },
      };
    });
    setConfirmNew(false);
    setNotice(kept ? { kind: "info", message: `${kept} was saved to drafts` } : null);
    showInvoiceTab();
  };

  const handleOpenDraft = (id: string) => {
    if (!state) return;
    const draft = state.drafts.find((d) => d.id === id);
    if (!draft) return;
    const opened = invoiceLabel(draft.invoice);
    const parked = isBlankInvoice(state.invoice) ? null : invoiceLabel(state.invoice);
    setState((s) => (s ? openDraft(s, id) : s));
    setNotice({ kind: "info", message: parked ? `Opened ${opened}. ${parked} was saved to drafts` : `Opened ${opened}` });
    showInvoiceTab();
  };

  /** Loads a past invoice's full contents, filled in like any saved invoice. */
  const loadPast = async (entry: PastInvoice): Promise<Invoice | null> => {
    const current = stateRef.current;
    if (!current) return null;
    try {
      const raw: unknown = JSON.parse(await getPastInvoice(entry.id));
      return hydrateInvoice(raw, newInvoice(current.profile, current.settings));
    } catch (err) {
      setNotice({ kind: "error", message: `${entry.number || "That invoice"} couldn't be opened: ${errorText(err)}` });
      return null;
    }
  };

  /** Imported invoices were rebuilt from a PDF, so they're worth a look before reuse. */
  const checkImported = (entry: PastInvoice) => (entry.imported ? ". It was read from a PDF, so check its items" : "");

  /** Opens a past invoice as it was, to correct and export again (which updates its record). */
  const handleOpenPast = async (entry: PastInvoice) => {
    const past = await loadPast(entry);
    const current = stateRef.current;
    if (!past || !current) return;
    const parked = isBlankInvoice(current.invoice) ? null : invoiceLabel(current.invoice);
    setState(replaceInEditor(current, past));
    setNotice({
      kind: "info",
      message: `Opened ${invoiceLabel(past)}${parked ? `. ${parked} was saved to drafts` : ""}. Exporting it again updates its record${checkImported(entry)}`,
    });
    showInvoiceTab();
  };

  /** Starts a new invoice from a past one: same client and items, next number, today's date. */
  const handleDuplicatePast = async (entry: PastInvoice) => {
    const past = await loadPast(entry);
    const current = stateRef.current;
    if (!past || !current) return;
    const parked = isBlankInvoice(current.invoice) ? null : invoiceLabel(current.invoice);
    const next = duplicateIntoEditor(current, past);
    setState(next);
    setNotice({
      kind: "info",
      message: `Started ${invoiceLabel(next.invoice)} from ${invoiceLabel(past)}${parked ? `. ${parked} was saved to drafts` : ""}${checkImported(entry)}`,
    });
    showInvoiceTab();
  };

  /** Picks PDFs, then reads them one by one into the review dialog. */
  const startImport = async () => {
    let picked;
    try {
      picked = await pickInvoicePdfs();
    } catch (err) {
      setNotice({ kind: "error", message: `The PDFs couldn't be opened: ${errorText(err)}` });
      return;
    }
    if (picked.length === 0) return;
    const run = ++importRun.current;
    const rows = picked.map((file, i) => pendingImportRow(`${run}-${i}`, file.name, file.path));
    setImportRows(rows);
    for (const [i, file] of picked.entries()) {
      const current = stateRef.current;
      if (importRun.current !== run || !current) return;
      let patch: Partial<ImportRow>;
      try {
        const read = readInvoice(await extractPdfText(await file.read()), newInvoice(current.profile, current.settings));
        patch = readImportRow(read);
      } catch (err) {
        patch = { status: "failed", error: `It couldn't be read: ${errorText(err)}` };
      }
      if (importRun.current !== run) return;
      const key = rows[i].key;
      setImportRows((list) => list && list.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    }
  };

  const cancelImport = () => {
    importRun.current++;
    setImportRows(null);
  };

  const setAllImportsPaid = (paid: boolean) =>
    setImportRows(
      (list) =>
        list &&
        list.map((row) =>
          row.status !== "read" ? row : { ...row, paidOn: paid ? row.paidOn || row.dueDate || row.issueDate : "" },
        ),
    );

  const handleImport = async () => {
    if (!importRows) return;
    const ready = importRows.filter((row) => row.include && importProblem(row, importRows, history ?? []) === null);
    setImporting(true);
    let added = 0;
    let skipped = 0;
    const failed: string[] = [];
    for (const row of ready) {
      try {
        if (await recordInvoice(recordForImport(row))) added++;
        else skipped++;
      } catch (err) {
        failed.push(`${row.fileName} (${errorText(err)})`);
      }
    }
    importRun.current++;
    setImporting(false);
    setImportRows(null);
    await refreshHistory();
    if (ready[0]) setSelectedClient(clientKey(ready[0].clientName));
    const summary = `Imported ${added === 1 ? "1 invoice" : `${added} invoices`}${skipped ? `; ${skipped} already in the history` : ""}`;
    setNotice(
      failed.length > 0
        ? { kind: "error", message: `${summary}. These couldn't be added: ${failed.join(", ")}` }
        : { kind: "info", message: summary },
    );
  };

  const handleSetPaid = (entry: PastInvoice, paid: boolean) => {
    const paidOn = paid ? todayIso() : null;
    setInvoicePaid(entry.id, paidOn)
      .then(() => {
        void refreshHistory();
        // Payment just came in, so this is when its receipt is to hand.
        if (paidOn && entry.receiptCount === 0) {
          setNotice({ kind: "paid", message: `${entry.number || "The invoice"} is marked paid`, entry: { ...entry, paidOn } });
        }
      })
      .catch((err) => setNotice({ kind: "error", message: `${entry.number} couldn't be updated: ${errorText(err)}` }));
  };

  const handleRemovePast = () => {
    if (!removingPast) return;
    const entry = removingPast;
    setRemovingPast(null);
    deletePastInvoice(entry.id)
      .then(refreshHistory)
      .catch((err) => setNotice({ kind: "error", message: `${entry.number} couldn't be removed: ${errorText(err)}` }));
  };

  const handleDeleteDraft = () => {
    if (!deleting) return;
    const id = deleting.id;
    setState((s) => (s ? deleteDraft(s, id) : s));
    setDeleting(null);
  };

  if (!state || !totals || !estimate) {
    return <div className="loading">Opening your invoices</div>;
  }

  const shortcut = navigator.platform.toLowerCase().includes("mac") ? "⌘E" : "Ctrl+E";

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="/favicon.png" alt="" width={22} height={22} />
          <span>Invoice Generator</span>
        </div>
        <div className="current">
          <span className="current-number">{state.invoice.number || "Untitled"}</span>
          <span className="current-total">
            {formatMoney(totals.total, state.invoice.currency)} {state.invoice.currency}
          </span>
        </div>
        <div className="topbar-actions">
          <span className={`save-status save-${saveStatus}`} aria-live="polite">
            {saveStatus === "saving" && "Saving"}
            {saveStatus === "saved" && "All changes saved"}
            {saveStatus === "error" && "Changes not saved"}
          </span>
          <AppearanceButton value={state.settings.appearance} onChange={(next) => updateSettings({ appearance: next })} />
          <button type="button" className="button" onClick={() => setConfirmNew(true)}>
            New invoice
          </button>
          <button
            type="button"
            className="button button-primary"
            onClick={() => void handleExport()}
            disabled={exporting}
            title={`Export PDF (${shortcut})`}
          >
            {exporting ? "Exporting…" : "Export PDF"}
          </button>
        </div>
      </header>

      <main className="workspace">
        <aside className="editor">
          <div className="tabs" role="tablist" aria-label="Editor">
            <button type="button" role="tab" aria-selected={tab === "invoice"} onClick={() => setTab("invoice")}>
              Invoice
            </button>
            <button type="button" role="tab" aria-selected={tab === "drafts"} onClick={() => setTab("drafts")}>
              Saved drafts
              {state.drafts.length > 0 && <span className="tab-count">{state.drafts.length}</span>}
            </button>
            <button type="button" role="tab" aria-selected={tab === "clients"} onClick={() => setTab("clients")}>
              Clients
            </button>
            <button type="button" role="tab" aria-selected={tab === "branding"} onClick={() => setTab("branding")}>
              Branding
            </button>
            <button type="button" role="tab" aria-selected={tab === "tax"} onClick={() => setTab("tax")}>
              Tax estimate
            </button>
          </div>
          <div className="editor-scroll" ref={editorScroll}>
            {tab === "tax" ? (
              <TaxForm settings={state.tax} estimate={estimate} onChange={updateTax} />
            ) : tab === "clients" ? (
              <ClientList
                clients={clients}
                loading={history === null}
                error={historyError}
                selected={shownClient?.key ?? null}
                onSelect={setSelectedClient}
                onImport={() => void startImport()}
              />
            ) : tab === "drafts" ? (
              <DraftsPanel
                invoice={state.invoice}
                drafts={state.drafts}
                onSaveAndStartNew={() => startNewInvoice(true)}
                onOpen={handleOpenDraft}
                onDelete={setDeleting}
              />
            ) : tab === "invoice" ? (
              <InvoiceForm
                invoice={state.invoice}
                clients={state.clients}
                hasTaxNumber={state.profile.taxNumber.trim() !== ""}
                onChange={updateInvoice}
                onForgetClient={(name) =>
                  setState((s) => (s ? { ...s, clients: s.clients.filter((c) => c.name !== name) } : s))
                }
                onOpenBranding={() => {
                  setTab("branding");
                  // Wait for the Branding form to mount, then take the user straight to the field.
                  requestAnimationFrame(() => {
                    const field = document.getElementById("gst-number");
                    field?.scrollIntoView({ block: "center" });
                    field?.focus({ preventScroll: true });
                  });
                }}
              />
            ) : (
              <BrandingForm
                profile={state.profile}
                settings={state.settings}
                onProfile={updateProfile}
                onSettings={updateSettings}
              />
            )}
          </div>
        </aside>

        <section
          className="desk"
          aria-label={tab === "tax" ? "Tax estimate" : tab === "clients" ? "Past invoices" : "Preview"}
        >
          {tab === "tax" && (
            <div className="desk-view">
              <div className="desk-toolbar">
                <span className="page-count">
                  {estimate.year} estimate for {TAX_YEARS[estimate.year].provinces[estimate.province].name}
                </span>
              </div>
              <TaxSummary estimate={estimate} invoice={state.invoice} totals={totals} />
            </div>
          )}
          {tab === "clients" && (
            <div className="desk-view">
              <div className="desk-toolbar">
                <span className="page-count">Past invoices, recorded each time you export a PDF</span>
              </div>
              <ClientInvoices
                client={shownClient}
                canOpenFiles={inDesktopApp}
                onSetPaid={handleSetPaid}
                onOpen={(entry) => void handleOpenPast(entry)}
                onDuplicate={(entry) => void handleDuplicatePast(entry)}
                onShowPdf={(entry) => entry.filePath && runFileAction(openExported, entry.filePath)}
                onDelete={setRemovingPast}
                onReceipts={setReceiptsFor}
              />
            </div>
          )}
          {/* Kept mounted while hidden, so the preview is already drawn when you come back. */}
          <div className="desk-view" hidden={tab === "tax" || tab === "clients"}>
            <div className="desk-toolbar">
              <span className="page-count">
                {layout.pages} {layout.pages === 1 ? "page" : "pages"}
                {layout.scale < 1 && `, scaled to ${Math.round(layout.scale * 100)}%`}
                {layout.tooLong && ", too long to fit on one"}
              </span>
              <div className="toolbar-controls">
                <label className="toolbar-check" title="Shrink the content as needed to keep the invoice on one page">
                  <input
                    type="checkbox"
                    checked={state.settings.fitOnePage}
                    onChange={(e) => updateSettings({ fitOnePage: e.target.checked })}
                  />
                  Fit to one page
                </label>
                <div className="segmented" role="radiogroup" aria-label="Paper size">
                  {(["LETTER", "A4"] as PageSize[]).map((size) => (
                    <button
                      key={size}
                      type="button"
                      role="radio"
                      aria-checked={state.settings.pageSize === size}
                      onClick={() => updateSettings({ pageSize: size })}
                    >
                      {size === "LETTER" ? "Letter" : "A4"}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {previewError && <p className="preview-error">The preview could not be drawn: {previewError}</p>}
            <PdfPreview bytes={previewBytes} onError={onPreviewError} />
          </div>

          {notice && (
            <div className={`notice notice-${notice.kind}`} role="status">
              {notice.kind === "exported" ? (
                <>
                  <span>
                    Exported <strong>{fileNameOf(notice.path)}</strong>
                  </span>
                  {inDesktopApp && (
                    <>
                      <button type="button" className="text-button" onClick={() => runFileAction(openExported, notice.path)}>
                        Open
                      </button>
                      <button type="button" className="text-button" onClick={() => runFileAction(revealExported, notice.path)}>
                        Show in folder
                      </button>
                    </>
                  )}
                </>
              ) : notice.kind === "paid" ? (
                <>
                  <span>{notice.message}</span>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setReceiptsFor(notice.entry);
                      setNotice(null);
                    }}
                  >
                    Attach receipt
                  </button>
                </>
              ) : (
                <span>{notice.message}</span>
              )}
              <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setNotice(null)}>
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <path d="M3.5 3.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>
          )}
        </section>
      </main>

      {isBlankInvoice(state.invoice) ? (
        <ConfirmDialog
          open={confirmNew}
          title="Start a new invoice?"
          confirmLabel="Start new invoice"
          onConfirm={() => startNewInvoice(false)}
          onCancel={() => setConfirmNew(false)}
        >
          <p>
            {invoiceLabel(state.invoice)} will be cleared from the editor. Your branding, saved clients and drafts stay as they
            are.
          </p>
        </ConfirmDialog>
      ) : (
        <ConfirmDialog
          open={confirmNew}
          title="Start a new invoice?"
          confirmLabel="Save draft and start new"
          onConfirm={() => startNewInvoice(true)}
          secondaryLabel="Discard"
          onSecondary={() => startNewInvoice(false)}
          onCancel={() => setConfirmNew(false)}
        >
          <p>
            Save {invoiceLabel(state.invoice)} to Saved drafts to finish it later, with its client and line items, or discard
            it. Your branding and saved clients stay as they are.
          </p>
        </ConfirmDialog>
      )}

      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `Delete draft ${invoiceLabel(deleting.invoice)}?` : "Delete draft?"}
        confirmLabel="Delete draft"
        danger
        onConfirm={handleDeleteDraft}
        onCancel={() => setDeleting(null)}
      >
        <p>Its client, line items and notes will be deleted. This can't be undone.</p>
      </ConfirmDialog>

      <ImportDialog
        rows={importRows}
        history={history ?? []}
        importing={importing}
        onChange={(key, patch) =>
          setImportRows((list) => list && list.map((row) => (row.key === key ? { ...row, ...patch } : row)))
        }
        onSetAllPaid={setAllImportsPaid}
        onCancel={cancelImport}
        onImport={() => void handleImport()}
      />

      <ConfirmDialog
        open={removingPast !== null}
        title={removingPast ? `Remove ${removingPast.number || "this invoice"} from the history?` : "Remove from the history?"}
        confirmLabel="Remove"
        danger
        onConfirm={handleRemovePast}
        onCancel={() => setRemovingPast(null)}
      >
        <p>
          It will no longer count toward {removingPast?.clientName || "the client"}'s totals. The PDF stays wherever you saved
          it.
          {removingPast && removingPast.receiptCount > 0 && (
            <>
              {" "}
              Its {removingPast.receiptCount === 1 ? "receipt is" : `${removingPast.receiptCount} receipts are`} deleted too.
            </>
          )}
        </p>
      </ConfirmDialog>

      <ReceiptsDialog
        invoice={receiptsFor}
        inDesktopApp={inDesktopApp}
        onClose={() => setReceiptsFor(null)}
        onChanged={() => void refreshHistory()}
      />
    </div>
  );
}
