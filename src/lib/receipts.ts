/**
 * Payment receipts attached to past invoices. The files themselves are kept by the
 * desktop app (src-tauri/src/receipts.rs); these helpers check and describe them.
 */

/** What a receipt can be, by extension. Keep in step with RECEIPT_TYPES in src-tauri/src/receipts.rs. */
export const RECEIPT_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  odt: "application/vnd.oasis.opendocument.text",
  rtf: "application/rtf",
  txt: "text/plain",
  csv: "text/csv",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
};

export const MAX_RECEIPT_BYTES = 25 * 1024 * 1024;

/** For a file input's accept attribute. */
export const RECEIPT_ACCEPT = Object.keys(RECEIPT_TYPES)
  .map((ext) => `.${ext}`)
  .join(",");

/** The last part of a path, whichever separator it uses. */
export function baseName(name: string): string {
  return (name.split(/[\\/]/).pop() ?? "").trim();
}

export function extensionOf(name: string): string {
  return /\.([^.]+)$/.exec(baseName(name))?.[1].toLowerCase() ?? "";
}

export function receiptKind(name: string): string | null {
  return RECEIPT_TYPES[extensionOf(name)] ?? null;
}

/** Why a file can't be attached, or null if it can. The desktop app checks the same things. */
export function receiptProblem(name: string, size: number): string | null {
  const file = baseName(name) || "That file";
  if (!receiptKind(name)) return `${file} can't be attached: receipts can be pictures, PDFs, or Word, Excel, text or email files`;
  if (size === 0) return `${file} is empty`;
  if (size > MAX_RECEIPT_BYTES) return `${file} is larger than 25 MB`;
  return null;
}

/** Pictures the app shows itself. HEIC and TIFF open in the system's viewer instead. */
export function canPreview(kind: string): boolean {
  return ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"].includes(kind);
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A pasted screenshot arrives as "image.png" (or with no name at all), so it is named
 * after when it was pasted instead: "Screenshot 2026-12-03 09.15.22.png".
 */
export function pastedName(file: { name: string; type: string }, when: Date): string {
  if (file.name && !/^image\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name)) return file.name;
  const ext = file.type === "image/jpeg" ? "jpg" : (file.type.split("/")[1] ?? "png");
  const date = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
  const time = `${pad(when.getHours())}.${pad(when.getMinutes())}.${pad(when.getSeconds())}`;
  return `Screenshot ${date} ${time}.${ext}`;
}

/** "840 bytes", "84 KB", "1.2 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const addedFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "short", day: "numeric" });

/** When a receipt was attached, as a local date: "Dec 3, 2026". */
export function formatAdded(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : addedFormat.format(date);
}
