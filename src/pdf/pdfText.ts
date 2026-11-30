import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * The text of a PDF with where each piece sits, for reading invoices back out of
 * PDFs (src/lib/importInvoice.ts). In the app, pdf.js runs in the worker set up by
 * pdfWorker.ts; in Node (the tests) it runs in-process.
 */

export interface TextRun {
  str: string;
  /** Left edge, in points from the left of the page. */
  x: number;
  /** Baseline, in points from the top of the page. */
  y: number;
  width: number;
  /** Font size in points. */
  size: number;
}

export interface PdfPageText {
  width: number;
  height: number;
  runs: TextRun[];
}

export interface PdfText {
  title: string;
  subject: string;
  creator: string;
  producer: string;
  pages: PdfPageText[];
}

/** Invoices are a page or two; this only stops a wrong pick from taking forever. */
const MAX_PAGES = 20;

export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  // pdf.js takes ownership of the buffer it is given, so it gets a copy.
  // Text is all that's needed, so font loading is off and font warnings are quiet.
  const task = getDocument({ data: bytes.slice(), disableFontFace: true, verbosity: 0 });
  try {
    const doc = await task.promise;
    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    const field = (key: string) => (typeof info[key] === "string" ? (info[key] as string) : "");
    const pages: PdfPageText[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const page = await doc.getPage(n);
      const [left, bottom, right, top] = page.view;
      const content = await page.getTextContent();
      const runs: TextRun[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str.trim() === "") continue;
        const [a, b, c, d, e, f] = item.transform as number[];
        runs.push({
          str: item.str,
          x: e - left,
          y: top - f,
          width: item.width,
          size: Math.hypot(c, d) || Math.hypot(a, b),
        });
      }
      pages.push({ width: right - left, height: top - bottom, runs });
      page.cleanup();
    }
    return { title: field("Title"), subject: field("Subject"), creator: field("Creator"), producer: field("Producer"), pages };
  } finally {
    await task.destroy();
  }
}
