import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

/**
 * A textarea that starts one line tall and grows with its text, so it sits in a row of
 * inputs but takes as many lines as are typed (Enter adds one).
 */
export function GrowingTextArea({ value, ...rest }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "rows"> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    // scrollHeight leaves out the borders, which a border-box height includes.
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  };
  useLayoutEffect(fit, [value]);
  // Long lines wrap differently once the web fonts load or the field changes width.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    observer.observe(el);
    document.fonts?.ready.then(fit);
    return () => observer.disconnect();
  }, []);
  return <textarea ref={ref} rows={1} value={value} {...rest} />;
}

/** Wraps an input with a currency symbol in front and/or a unit after it ("hrs", "/hr", "days"). */
export function Adorned({ prefix, suffix, children }: { prefix?: string; suffix?: string; children: ReactNode }) {
  return (
    <div
      className={`adorned ${prefix ? "has-prefix" : ""}`}
      style={suffix ? ({ "--suffix-width": `calc(${suffix.length}ch + 4px)` } as CSSProperties) : undefined}
    >
      {prefix && (
        <span className="prefix" aria-hidden="true">
          {prefix}
        </span>
      )}
      {children}
      {suffix && (
        <span className="suffix" aria-hidden="true">
          {suffix}
        </span>
      )}
    </div>
  );
}

interface FieldShell {
  label: string;
  hint?: ReactNode;
  hintTone?: "neutral" | "good" | "warn";
  className?: string;
}

function Hint({ id, hint, tone }: { id: string; hint?: ReactNode; tone?: FieldShell["hintTone"] }) {
  if (!hint) return null;
  return (
    <p id={id} className={`hint hint-${tone ?? "neutral"}`}>
      {hint}
    </p>
  );
}

type TextFieldProps = FieldShell &
  Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> & {
    value: string;
    onChange: (value: string) => void;
  };

export function TextField({ label, hint, hintTone, className, value, onChange, id: givenId, ...rest }: TextFieldProps) {
  const generatedId = useId();
  const id = givenId ?? generatedId;
  return (
    <div className={`field ${className ?? ""}`}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...rest}
      />
      <Hint id={`${id}-hint`} hint={hint} tone={hintTone} />
    </div>
  );
}

type TextAreaProps = FieldShell &
  Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> & {
    value: string;
    onChange: (value: string) => void;
  };

export function TextArea({ label, hint, hintTone, className, value, onChange, rows = 3, ...rest }: TextAreaProps) {
  const id = useId();
  return (
    <div className={`field ${className ?? ""}`}>
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...rest}
      />
      <Hint id={`${id}-hint`} hint={hint} tone={hintTone} />
    </div>
  );
}

type SelectFieldProps = FieldShell &
  Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value"> & {
    value: string;
    onChange: (value: string) => void;
    children: ReactNode;
  };

export function SelectField({ label, hint, hintTone, className, value, onChange, children, ...rest }: SelectFieldProps) {
  const id = useId();
  return (
    <div className={`field ${className ?? ""}`}>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
        {children}
      </select>
      <Hint id={`${id}-hint`} hint={hint} tone={hintTone} />
    </div>
  );
}

type AdornedFieldProps = FieldShell &
  Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> & {
    value: string;
    onChange: (value: string) => void;
  };

/** A dollar amount, tidied to "12,500" when the field is left. */
export function MoneyField({
  label,
  hint,
  hintTone,
  className,
  value,
  onChange,
  onBlur,
  ...rest
}: AdornedFieldProps & { onBlur?: () => void }) {
  const id = useId();
  return (
    <div className={`field ${className ?? ""}`}>
      <label htmlFor={id}>{label}</label>
      <div className="money-input">
        <span aria-hidden="true">$</span>
        <input
          id={id}
          className="num"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          aria-describedby={hint ? `${id}-hint` : undefined}
          {...rest}
        />
      </div>
      <Hint id={`${id}-hint`} hint={hint} tone={hintTone} />
    </div>
  );
}

export function PercentField({ label, hint, hintTone, className, value, onChange, ...rest }: AdornedFieldProps) {
  const id = useId();
  return (
    <div className={`field ${className ?? ""}`}>
      <label htmlFor={id}>{label}</label>
      <div className="rate-input">
        <input
          id={id}
          className="num"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          {...rest}
        />
        <span aria-hidden="true">%</span>
      </div>
      <Hint id={`${id}-hint`} hint={hint} tone={hintTone} />
    </div>
  );
}

export function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  className,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <label className={`checkbox ${className ?? ""}`}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function IconButton({
  label,
  onClick,
  children,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export const RemoveIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3.5 3.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const UpIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3.5 8.5L7 5l3.5 3.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const DownIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="M3.5 5.5L7 9l3.5-3.5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CopyIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" stroke="currentColor" strokeWidth="1.4" fill="none" />
    <path d="M9.5 2.5h-6a1 1 0 0 0-1 1v6" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" />
  </svg>
);

export const EditIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path
      d="M8.8 3.2l2 2M2.5 11.5l.5-2.5 6.3-6.3a1 1 0 0 1 1.4 0l.6.6a1 1 0 0 1 0 1.4L5 11l-2.5.5z"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinejoin="round"
    />
  </svg>
);

export const FileIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path
      d="M8 1.75H4a1 1 0 0 0-1 1v8.5a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.75L8 1.75zM8 1.75v3h3M5 7.5h4M5 9.5h3"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinejoin="round"
      strokeLinecap="round"
    />
  </svg>
);

export const PaperclipIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path
      d="M11.6 6.6L7.1 11.1a2.9 2.9 0 0 1-4.1-4.1l4.8-4.8a1.95 1.95 0 0 1 2.75 2.75L5.8 9.7a1 1 0 0 1-1.4-1.4l4.1-4.1"
      stroke="currentColor"
      strokeWidth="1.3"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
