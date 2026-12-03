# Invoice Generator

A desktop app for making branded invoices and exporting them as PDFs. Built with Tauri 2, React and TypeScript.

- **Branding:** upload your logo (PNG, JPG or SVG) and the invoice takes its colours from it. Business name, contact details and three typefaces. It starts neutral, so any brand fits.
- **Line items:** a description plus optional details, which can run to several lines (press Enter for each). Bill each item by the hour (hours × hourly rate), as a flat rate, or per unit (quantity × unit price). The invoice's columns adapt: all-hourly invoices show an Hours column, and an invoice of only flat-rate items shows just the amounts. Or switch the invoice to one flat rate: the items are listed without prices and a single amount covers them all.
- **Payment terms:** due immediately, net any number of days (the due date follows the issue date), or a custom due date.
- **Clients:** name, contact person, address, email and phone, saved for reuse on later invoices.
- **Saved drafts:** put an invoice aside, client and line items and all, and start the next one. New invoice offers to save the current one as a draft, and the Saved drafts tab lists them with their items and totals. Opening a draft swaps it with the invoice in the editor, so nothing you've typed is lost; a blank invoice is simply let go, and gives its number back.
- **GST/HST number:** printed under your contact details, with a format check for Canadian numbers (`123456789 RT0001`). An optional second registration number covers QST or PST.
- **Taxes:** presets for every province and territory, or any custom combination. Items can be marked as not taxable (reimbursed expenses, for example).
- **Live preview:** the preview is the real PDF drawn with pdf.js, so what you see is exactly what gets exported.
- **Fit to one page:** on by default. When an invoice runs past one page, its text and spacing shrink just enough to bring it back to one (down to 75%); the preview says how far. Longer invoices keep full size and run onto more pages.
- **PDF export:** native save dialog, then Open or Show in folder. Letter or A4.
- **Clients and past invoices:** every PDF you export is recorded in a local SQLite database under its client. The Clients tab lists each client with what they still owe and how many invoices are overdue; pick one to see everything they've been billed, paid and owe, and each invoice with its status. From there you can mark an invoice paid (or unpaid again), start a new invoice from it (same client and items, next number, today's date), open it in the editor to correct it, open its PDF, or remove it from the history. Exporting an invoice again updates its record and keeps whether it was paid. Invoices made before the history existed can be imported from their PDFs (see below).
- **Payment receipts:** attach proof of payment to a paid invoice: screenshots, photos, PDFs, or Word, Excel, text or email files, up to 25 MB each. Marking an invoice paid offers to attach its receipt; after that, the paperclip beside its Paid status shows how many it has and opens them. Drop files in, choose them, or paste a screenshot straight from the clipboard (Ctrl+V after Win+Shift+S). Pictures show as thumbnails; any receipt opens in its usual app or can be shown in its folder. The app keeps its own copy, so a receipt stays attached even if the original is moved or deleted.
- **Tax estimate:** how much of each invoice to set aside for income tax and CPP/QPP, and how much GST/HST to remit, for every province and territory.
- **Light and dark:** the app follows your system's theme, or the button in the top bar sets Light or Dark. The invoice and its preview stay white, as they print.
- **Remembers things:** branding, numbering, saved clients, the invoice in the editor, saved drafts and the tax estimate's inputs are saved automatically.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer and [Rust](https://rustup.rs) 1.90 or newer (`rustup update` brings an older install up to date). On macOS, also install the Xcode command line tools (`xcode-select --install`). On Windows, the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) page covers the build tools; WebView2 is already on Windows 10 and 11.

```sh
npm install
npm run tauri dev
```

The first run compiles the Rust side, which takes a few minutes. After that, changes to the interface reload instantly.

To build an installer (`.dmg`/`.app` on macOS, `.msi`/`.exe` on Windows):

```sh
npm run tauri build
```

The result is in `src-tauri/target/release/bundle/`.

`npm run dev` also works in an ordinary browser for interface work. In that mode it saves to localStorage and downloads the PDF instead of showing a save dialog.

## Releases

`.github/workflows/release.yml` builds everything on GitHub and publishes it under Releases:

| System | Installers | Standalone binary |
| --- | --- | --- |
| macOS | `.dmg`, one universal app for Apple silicon and Intel | None: the `.app` in the `.dmg` is the app |
| Windows | `-setup.exe` and `.msi` | `invoice-generator_<version>_windows_x64.exe`, runs without installing |
| Linux | `.AppImage`, `.deb` and `.rpm` | `invoice-generator_<version>_linux_x64`, needs WebKitGTK 4.1 |

To make a release:

1. Set the new version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and commit.
2. Tag and push it: `git tag v0.2.0 && git push origin v0.2.0`. You can also start it from the Actions tab with **Run workflow**, which builds whatever version is on that branch and creates the tag when it publishes. Untick **Publish** there to stop at a draft, for a test run.

The workflow checks that the three version numbers match each other and the tag, typechecks, and runs the tests. It then uploads each build to a draft release and publishes it once all five builds have succeeded, with GitHub's generated notes. If a build fails, the draft stays unpublished; re-running the workflow replaces its files and publishes it when everything passes. A version that is already published is refused, so bump it first.

The standalone binaries are built separately with `--no-bundle`, so they aren't marked as coming from an installer.

The builds aren't code-signed unless you add certificates, so macOS asks people to allow the app once in Privacy & Security, and Windows SmartScreen shows a warning. To sign and notarize the Mac app, add these repository secrets (Settings > Secrets and variables > Actions) and the workflow picks them up: `APPLE_CERTIFICATE` (the .p12 exported from Keychain Access, base64-encoded), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for notarization `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID`. Tauri's [signing guides](https://v2.tauri.app/distribute/sign/macos/) cover getting them, and Windows signing.

## Logo and colours

The app starts unbranded: no logo, no business name, and neutral charcoal colours. Add your logo in Branding and the invoice takes its colours from it:

1. The logo is trimmed (transparent or white margins), an off-white background is cleaned up, and it is sized for its shape: stacked or square logos print taller than wide wordmarks.
2. Its main colours are found by clustering the pixels (`src/lib/palette.ts`) and shown as a strip in Branding → Colours.
3. They are assigned to three roles and applied straight away:
   - **Main**, the darkest colour: title, totals, rules, and body text when dark enough
   - **Accent**, the most vivid colour that still reads as text: the amount due and the start of the top band
   - **Highlight**, the lightest vivid colour: where the top band fades to

You can change any of them afterwards; "Use logo colours" puts the extracted ones back. Removing the logo returns to the neutral colours, unless you had changed them by hand.

Every other colour on the invoice is derived from those three by `src/pdf/theme.ts`, which also keeps text readable if a colour is pale: a light main or accent colour is darkened for text, and only the decorative band uses colours at full strength.

Square or stacked logos sit beside your contact details; wide ones sit above them.

## Tax estimate

The Tax estimate tab works out a sole proprietor's year from expected revenue and expenses, plus any employment income, RRSP/FHSA deductions, tax deducted at work and instalments already paid. It shows:

- **The share of each invoice to set aside** for income tax and CPP/QPP: the tax the business adds, divided by revenue. With a job as well, only the extra tax from the business counts. The current invoice gets a line saying exactly how much to move to savings when it's paid, including the sales tax on it.
- **The tax on the next $1,000** of revenue, so you can see where the brackets and CPP maximums fall.
- **A full breakdown:** CPP or QPP on both halves (with CPP2), the deductible and credit portions, federal tax, provincial tax with Ontario's surtax and Health Premium and the BC and Ontario tax reductions, and in Québec the abatement, QPIP, the deduction for workers and the Health Services Fund.
- **GST/HST to remit** under the regular method (less input tax credits) or the Quick Method (service-business remittance rate and the 1% credit, with the amount kept added to income), and a warning once revenue passes the $30,000 small supplier limit.
- **Instalments and due dates.**

It is an estimate. Other credits and deductions (tuition, medical, donations, dependants), refundable benefits, low-income reductions outside BC and Ontario, PST and QST, and Québec's prescription drug insurance premium are left out, and employment income is assumed to come from one employer.

The rates are in `src/lib/taxRates.ts`, one table per year, with sources listed at the top. The 2026 table comes from CRA's payroll formulas (T4127, July 2026 edition, which includes BC's, Newfoundland and Labrador's and PEI's mid-year changes), Finances Québec's 2026 parameters, and CRA guide RC4058 for Quick Method rates. To add a year, copy the table, update the figures and add it to `TAX_YEARS`; the year picker shows it automatically.

`npm test` checks the calculations against EY's published 2026 combined rate tables for each province and against worked examples (CPP shared between a job and a business, Québec, the Quick Method).

## Importing old invoices

Clients → **Import PDFs…** reads invoices back out of their PDFs and adds them to the history, so clients' totals include work billed before the history existed. Pick any number of PDFs; each is read and shown for review before anything is saved.

- **PDFs made by this app** (any version) are read in full: number, reference, client with contact, address, email and phone, dates and payment terms, every line item with its details, billing type, quantity, rate and whether it was taxed, the taxes, notes and the totals. The number and client come from the PDF's title and subject, which the app has always set; everything else is located by the labels the layout prints ("Bill to", "Issued", "Description", "Subtotal"…). If the items read don't add up to the printed total, the row says so.
- **PDFs from other software** get a best-effort read of the invoice number, issue and due dates, client ("Bill to") and total, flagged for checking. Their line items aren't read.

In the review, every field can be corrected. Invoices past their due date start out marked paid on that date, since most old invoices are; clear the date for any still owed, or use Mark all paid / Mark all unpaid. A row can't be imported without a number, issue date and total, and one that matches an invoice already in the history (same number, same client) is skipped: an import never replaces a record. Imported invoices are marked "imported" in the client's list and link to their PDF, which Open PDF opens. Opening or copying one works like any other past invoice, with a reminder to check the items.

## Where your data lives

In the app's data folder:

| System | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/com.abstraction.invoicegenerator/` |
| Windows | `%APPDATA%\com.abstraction.invoicegenerator\` |
| Linux | `~/.local/share/com.abstraction.invoicegenerator/` |

- `state.json` holds your branding, settings, saved clients, the invoice in the editor, saved drafts and the tax estimate's inputs. Saves are atomic (write to a temp file, then rename). If the file is ever unreadable, it is moved aside as `state.unreadable-<time>.json` rather than overwritten.
- `invoices.db` is a SQLite database of every exported invoice: one row per invoice in the `invoices` table, with its client, dates, totals in cents, when it was paid, where its PDF was saved, and the whole invoice as JSON. Any SQLite tool can read it, for example `sqlite3 invoices.db "SELECT client_name, currency, SUM(total_cents) / 100.0 FROM invoices WHERE paid_on IS NULL GROUP BY client_key, currency"` for what each client owes. Schema changes are numbered migrations in `src-tauri/src/history.rs`, tracked with `PRAGMA user_version`.
- `receipts/` holds the app's copies of payment receipts, named `<id>-<file name>`, each listed in the database's `receipts` table against its invoice. Removing a receipt deletes its copy; removing an invoice from the history removes its receipts too. Only pictures, PDFs and document, spreadsheet, text and email files are accepted, since receipts open in the system's default app.

## How it fits together

```
src/
  App.tsx                 Layout, autosave, preview and export flow
  components/             Invoice, Saved drafts, Clients, Branding and Tax estimate panels, line items, PDF preview, tax summary, import review, receipts
  lib/
    palette.ts            Finds a logo's main colours and assigns them to roles
    color.ts              Contrast, CIELAB and OKLCH helpers
    money.ts              Integer-cent arithmetic and currency formatting
    state.ts              Defaults, tax presets, numbering, loading older saves
    drafts.ts             Saving, opening and deleting drafts
    history.ts            Past invoices grouped by client, totals, new invoices from old ones, import review rows
    importInvoice.ts      Reads an invoice back out of a PDF's text
    receipts.ts           Which files can be receipts, and naming pasted screenshots
    native.ts             The bridge to Rust (with browser fallbacks)
    registration.ts       GST/HST number checks
    logo.ts               Normalises uploaded logos for embedding
    taxRates.ts           Tax rates and thresholds by year, with sources
    taxEstimate.ts        Income tax, CPP/QPP and GST/HST calculations
    taxSettings.ts        Turns the Tax estimate form into calculator input
  pdf/
    InvoiceDocument.tsx   The invoice layout (@react-pdf/renderer)
    theme.ts              Turns the three brand colours into the invoice's full colour set
    pdfText.ts            A PDF's text with positions (pdf.js), for importing
    fonts.ts              Typeface registration
  assets/fonts/           Bundled TTFs (IBM Plex Sans, Source Serif 4, IBM Plex Mono)
src-tauri/
  src/lib.rs              Commands: load_state, save_state, export_pdf, open/reveal, picking and reading PDFs to import
  src/history.rs          The invoice history database (SQLite): record, list, mark paid, remove
  src/receipts.rs         Payment receipts: copies in the receipts folder, listed in the database
  tauri.conf.json         Window, CSP and bundle settings
scripts/sample-pdf.tsx    Renders a sample invoice without the app
scripts/tax.test.ts       Checks the tax estimate (npm test)
scripts/drafts.test.ts    Checks drafts and loading saves with them (npm test)
scripts/history.test.ts   Checks client totals, new invoices from past ones and the import review (npm test)
scripts/import.test.ts    Renders invoices with the app's layout and checks the importer reads them back exactly (npm test)
scripts/receipts.test.ts  Checks which files can be receipts, matching the Rust side (npm test)
```

The PDF is generated in the webview with `@react-pdf/renderer`, then sent to Rust as raw bytes. Rust shows the save dialog and writes the file, so the webview has no general file system access. Open and Show in folder only work on files the app exported or imported: during the current session, or recorded in the invoice history (which only accepts paths exported or picked in the session that recorded them). Importing reads only the files picked in the dialog, through Rust, so the webview still has no general file access.

`cargo test` in `src-tauri` checks the history database: migrations, that exporting again updates a record without losing its paid date, that imports never replace a record, and that receipts are stored, refused and removed (with their invoice) as they should be.

Money is calculated in integer cents. Tax is calculated on the subtotal of taxable items and rounded half away from zero.

## Checking layout changes quickly

```sh
npm run sample-pdf -- --font=serif --size=A4 --items=20
npm run sample-pdf -- --logo=path/to/logo.png --colors=#01183F,#015CE7,#08E9FC
```

This writes `sample-invoice.pdf` using the same layout code as the app.

## Notes

- Tax presets use the CRA's published rates (Nova Scotia's HST is 14% since April 1, 2025). Which taxes apply depends on the place of supply, so check unusual cases with your accountant.
- The invoice fonts cover the Latin-1 character set, which includes French accents. Characters outside it (for example Polish or Vietnamese letters) will not render in the PDF.
- Fonts are licensed under the SIL Open Font License; see `src/assets/fonts/`.
- The app icon is a placeholder. Replace `app-icon.png` and run `npx tauri icon app-icon.png -o src-tauri/icons` to regenerate the icon set.
