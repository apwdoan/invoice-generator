import type { ProvinceCode } from "./taxRates";

export type PageSize = "LETTER" | "A4";
export type InvoiceFont = "sans" | "serif" | "mono";
/** The app's colour theme. The invoice itself is always printed on white. */
export type Appearance = "system" | "light" | "dark";
/** Due on the issue date, a number of days after it (`Invoice.netDays`), or on a date picked by hand. */
export type PaymentTerms = "receipt" | "net" | "custom";
/** Each item priced on its own, or one flat rate (`Invoice.flatFee`) covering every item. */
export type Pricing = "items" | "flat";

export interface Logo {
  /** PNG or JPEG data URL, normalised on upload so react-pdf can always embed it. */
  dataUrl: string;
  width: number;
  height: number;
  /** Main colours found in the logo, darkest first. */
  palette: string[];
}

/** The invoice's colour roles. */
export interface BrandColors {
  /** Title, totals, rules and (when dark enough) body text. */
  primary: string;
  /** Amount due and the start of the top band. */
  accent: string;
  /** Where the top band fades to. The same as accent gives a solid band. */
  highlight: string;
}

export interface BusinessProfile {
  name: string;
  logo: Logo | null;
  /** Logo height on the invoice, in PDF points. */
  logoHeight: number;
  /** Hide the name when the logo already contains it (a wordmark). */
  showName: boolean;
  colors: BrandColors;
  font: InvoiceFont;
  address: string;
  email: string;
  phone: string;
  website: string;
  taxNumberLabel: string;
  taxNumber: string;
  extraTaxNumberLabel: string;
  extraTaxNumber: string;
  defaultNotes: string;
  footer: string;
}

export interface Client {
  name: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
}

/**
 * How a line item is priced:
 * - hourly: hours times an hourly rate
 * - flat: one fixed amount
 * - unit: a quantity times a unit price (how every item worked before billing types existed)
 */
export type Billing = "hourly" | "flat" | "unit";

export interface LineItem {
  id: string;
  description: string;
  detail: string;
  billing: Billing;
  /** Hours or quantity. Ignored for flat items. Kept as strings so fields can be edited freely ("1.", ""). */
  quantity: string;
  /** The hourly rate, unit price or flat amount. */
  unitPrice: string;
  taxable: boolean;
}

export interface TaxLine {
  id: string;
  label: string;
  /** Percentage, e.g. "5" or "9.975". */
  rate: string;
}

export interface Invoice {
  number: string;
  reference: string;
  issueDate: string;
  terms: PaymentTerms;
  /** Days from the issue date to the due date when the terms are "net". Kept as typed. */
  netDays: string;
  dueDate: string;
  currency: string;
  client: Client;
  pricing: Pricing;
  /** The one price for every item when pricing is "flat". Item prices are kept but ignored. */
  flatFee: string;
  items: LineItem[];
  taxes: TaxLine[];
  notes: string;
}

export interface Settings {
  pageSize: PageSize;
  /** Shrink the invoice's content as needed to keep it on one page. */
  fitOnePage: boolean;
  appearance: Appearance;
  numberPrefix: string;
  nextNumber: number;
  numberDigits: number;
}

/** Inputs to the tax estimate. Amounts are kept as typed, like invoice fields. */
export interface TaxSettings {
  year: number;
  province: ProvinceCode;
  revenue: string;
  expenses: string;
  employmentIncome: string;
  taxDeductedAtWork: string;
  rrsp: string;
  instalmentsPaid: string;
  gstRegistered: boolean;
  gstMethod: "regular" | "quick";
  /** Percentage of revenue GST/HST is charged on. */
  taxableShare: string;
  gstOnExpenses: string;
}

/** An invoice put aside to finish later, with its client, line items and everything else kept as they were. */
export interface Draft {
  id: string;
  /** When it was put aside, as an ISO timestamp. */
  savedAt: string;
  invoice: Invoice;
}

/**
 * An exported invoice in the history database, without the full invoice
 * (fetched on its own when it is opened or copied).
 */
export interface PastInvoice {
  id: number;
  number: string;
  clientName: string;
  /** The trimmed, lowercased client name that invoices are grouped by. */
  clientKey: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  /** The date it was marked paid (YYYY-MM-DD), or null while unpaid. */
  paidOn: string | null;
  /** When it was last exported, as an ISO timestamp. */
  exportedAt: string;
  /** Where the PDF was saved, when known. */
  filePath: string | null;
  /** Read back from a PDF made before the history existed, so its line items were reconstructed. */
  imported: boolean;
  /** How many payment receipts are attached. */
  receiptCount: number;
}

/** A payment receipt (screenshot, photo, PDF or document) attached to a past invoice. */
export interface Receipt {
  id: number;
  invoiceId: number;
  /** The name of the file as it was attached. */
  fileName: string;
  /** Its MIME type, from its extension. */
  kind: string;
  /** In bytes. */
  size: number;
  /** When it was attached, as an ISO timestamp. */
  addedAt: string;
}

/** What is sent to the history when an invoice is exported. */
export interface NewPastInvoice {
  number: string;
  clientName: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  filePath: string | null;
  /** The whole invoice, so it can be opened or copied later. */
  invoiceJson: string;
  /** Read from an old PDF. An import never replaces an invoice already in the history. */
  imported?: boolean;
  /** When an imported invoice was paid. Exports leave the paid date as it was. */
  paidOn?: string | null;
}

export interface AppState {
  version: 2;
  profile: BusinessProfile;
  settings: Settings;
  invoice: Invoice;
  /** Invoices put aside, most recent first. The one in the editor is never among them. */
  drafts: Draft[];
  clients: Client[];
  tax: TaxSettings;
}
