import { GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

// pdf.js parses in a worker. Imported for its side effect by everything that uses pdf.js in the app.
GlobalWorkerOptions.workerSrc = workerUrl;
