// Generates a small sample PDF used for manual testing.
import * as mupdf from "mupdf";
import fs from "node:fs";
const doc = new mupdf.PDFDocument();
const times = doc.addFont(new mupdf.Font("Times-Roman"));
const helvB = doc.addFont(new mupdf.Font("Helvetica-Bold"));
const enc = (font, s) => [...s].map(c => font.encodeCharacter(c).toString(16).padStart(4, "0")).join("");
const T = new mupdf.Font("Times-Roman"), H = new mupdf.Font("Helvetica-Bold");
const content = `
0.95 0.95 0.85 rg 40 600 515 140 re f
BT /H 24 Tf 0.1 0.2 0.6 rg 72 700 Td <${enc(H, "Quarterly Report 2026")}> Tj ET
BT /T 12 Tf 0 0 0 rg 72 660 Td <${enc(T, "Revenue grew by 12 percent compared to last year.")}> Tj ET
BT /T 12 Tf 0 0 0 rg 72 640 Td <${enc(T, "Prepared by the finance team in Oslo.")}> Tj ET
BT /T 12 Tf 0.6 0 0 rg 72 400 Td <${enc(T, "Confidential - do not distribute")}> Tj ET
`;
const page = doc.addPage([0, 0, 595, 842], 0, { Font: { T: times, H: helvB } }, content);
doc.insertPage(-1, page);
doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, { Font: { T: times } },
  `BT /T 18 Tf 72 760 Td <${enc(T, "Page two")}> Tj ET`));
fs.mkdirSync("public", { recursive: true });
fs.writeFileSync("public/sample.pdf", doc.saveToBuffer("compress").asUint8Array());
console.log("wrote public/sample.pdf");
