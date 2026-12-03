/**
 * Checks which files can be attached as payment receipts and how they're named and described:
 *   npm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { canPreview, formatSize, pastedName, RECEIPT_TYPES, receiptKind, receiptProblem } from "../src/lib/receipts";

describe("receipts", () => {
  it("takes pictures, PDFs and documents, and nothing else", () => {
    assert.equal(receiptKind("Screenshot.PNG"), "image/png");
    assert.equal(receiptKind("C:\\Downloads\\e-transfer.pdf"), "application/pdf");
    assert.equal(receiptKind("statement.xlsx"), RECEIPT_TYPES.xlsx);
    assert.equal(receiptKind("setup.exe"), null);
    assert.equal(receiptKind("no-extension"), null);
    assert.match(receiptProblem("run.bat", 10) ?? "", /can't be attached/);
    assert.match(receiptProblem("blank.png", 0) ?? "", /empty/);
    assert.match(receiptProblem("scan.pdf", 26 * 1024 * 1024) ?? "", /25 MB/);
    assert.equal(receiptProblem("scan.pdf", 1024), null);
  });

  it("allows the same types as the desktop app", () => {
    const rust = readFileSync(fileURLToPath(new URL("../src-tauri/src/receipts.rs", import.meta.url)), "utf8");
    const listed = [...rust.matchAll(/\("([a-z]+)", "([^"]+)"\)/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(Object.fromEntries(listed), RECEIPT_TYPES);
  });

  it("names pasted screenshots after when they were pasted", () => {
    const when = new Date(2026, 11, 3, 9, 5, 7);
    assert.equal(pastedName({ name: "image.png", type: "image/png" }, when), "Screenshot 2026-12-03 09.05.07.png");
    assert.equal(pastedName({ name: "", type: "image/jpeg" }, when), "Screenshot 2026-12-03 09.05.07.jpg");
    assert.equal(pastedName({ name: "Bank transfer.png", type: "image/png" }, when), "Bank transfer.png");
  });

  it("previews only pictures the app can draw", () => {
    assert.equal(canPreview("image/png"), true);
    assert.equal(canPreview("image/heic"), false);
    assert.equal(canPreview("application/pdf"), false);
  });

  it("describes sizes", () => {
    assert.equal(formatSize(840), "840 bytes");
    assert.equal(formatSize(86_000), "84 KB");
    assert.equal(formatSize(1_258_291), "1.2 MB");
  });
});
