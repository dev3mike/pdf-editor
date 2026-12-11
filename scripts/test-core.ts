// Smoke test for the editing core. Run with: npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as mupdf from "mupdf";
import { PdfEditor } from "../src/core/editor.ts";

const ed = PdfEditor.open(fs.readFileSync("public/sample.pdf"));
const find = (text: string) => ed.textLines(0).find((l) => l.text === text);

// In-place edit keeps font, size and color.
const original = find("Revenue grew by 12 percent compared to last year.");
assert.ok(original, "sample line exists");
ed.replaceLine(0, original.index, "Revenue grew by 27 percent — a record year!");
const edited = find("Revenue grew by 27 percent — a record year!");
assert.ok(edited, "edited line is found");
assert.equal(edited.fontName, original.fontName);
assert.equal(edited.size, original.size);
assert.equal(find(original.text), undefined, "old text is really gone");

// New text, including non-Latin characters.
ed.addText(0, [72, 300], "Added text", 14, [0, 0.4, 0]);
ed.addText(0, [72, 330], "Привет мир", 14, [0, 0, 0]);
assert.ok(find("Added text") && find("Привет мир"));

// Annotations.
ed.addInk(0, [[[80, 500], [150, 540], [220, 500]]], [1, 0, 0], 2);
assert.ok(ed.addHighlight(0, [72, 200], [200, 200], [1, 1, 0]));
assert.equal(ed.annotations(0).length, 2);

// Erasing removes content for real.
const confidential = find("Confidential - do not distribute")!;
ed.eraseArea(0, confidential.bbox);
assert.equal(find("Confidential - do not distribute"), undefined);

// Undo brings it back.
ed.undo();
assert.ok(find("Confidential - do not distribute"));

// Pages.
ed.rotatePage(1, 90);
ed.merge(fs.readFileSync("public/sample.pdf"));
assert.equal(ed.pageCount, 4);
ed.movePage(3, 0);
ed.deletePage(0);
assert.equal(ed.pageCount, 3);

// Saving produces a valid PDF that keeps the edits.
const out = ed.save();
const reopened = mupdf.Document.openDocument(out, "application/pdf");
assert.equal(reopened.countPages(), 3);
const text = reopened.loadPage(0).toStructuredText("").asText();
assert.match(text, /27 percent — a record year!/);
assert.doesNotMatch(text, /12 percent/);

const file = path.join(os.tmpdir(), "pdf-editor-test.pdf");
fs.writeFileSync(file, out);
console.log(`✓ all core tests passed (output: ${file})`);
