import { useEffect, useId, useRef, type ReactNode } from "react";

interface Props {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  /** A second way forward, shown between Cancel and the main action. */
  secondaryLabel?: string;
  onSecondary?: () => void;
  /** The main action can't be undone: it is shown in red, and Cancel has the focus instead. */
  danger?: boolean;
}

export function ConfirmDialog({ open, title, children, confirmLabel, onConfirm, onCancel, secondaryLabel, onSecondary, danger }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <h2 id={titleId}>{title}</h2>
      <div className="dialog-body">{children}</div>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onCancel} autoFocus={danger}>
          Cancel
        </button>
        {secondaryLabel && onSecondary && (
          <button type="button" className="button" onClick={onSecondary}>
            {secondaryLabel}
          </button>
        )}
        <button type="button" className={`button ${danger ? "button-danger" : "button-primary"}`} onClick={onConfirm} autoFocus={!danger}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
