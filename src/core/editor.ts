/**
 * PdfEditor: a thin, UI-free wrapper around MuPDF that holds one open PDF
 * and exposes the editing operations the app needs.
 *
 * All coordinates passed in and out use MuPDF "page space": points, origin at
 * the top-left of the (rotated) page, y growing downwards. The UI only has to
 * multiply by its zoom factor.
 */
import * as mupdf from "mupdf";

export type Rect = [number, number, number, number];
export type Point = [number, number];
export type RGB = [number, number, number];

export interface TextLine {
  /** Index of the line on its page, stable until the page changes. */
  index: number;
  text: string;
  bbox: Rect;
  /** Baseline origin of the first character. */
  origin: Point;
  /** Writing direction (unit vector), [1, 0] for normal horizontal text. */
  dir: Point;
  size: number;
  color: RGB;
  fontName: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

export interface AnnotInfo {
  index: number;
  type: string;
  bbox: Rect;
}

export interface RenderedPage {
  width: number;
  height: number;
  /** RGBA pixels, ready for `new ImageData()`. */
  pixels: Uint8ClampedArray;
}

interface LineData extends TextLine {
  font: mupdf.Font;
}

const EDIT_FONT_PREFIX = "MXF";
const WRAP_MARKER = "q % pdf-editor\n";

export class PdfEditor {
  readonly doc: mupdf.PDFDocument;
  private lineCache = new Map<number, LineData[]>();
  private fontRefs = new Map<string, mupdf.PDFObject>();
  private fontCounter = 0;

  private constructor(doc: mupdf.PDFDocument) {
    this.doc = doc;
    this.doc.enableJournal();
  }

  static open(data: Uint8Array | ArrayBuffer): PdfEditor {
    const doc = mupdf.Document.openDocument(data, "application/pdf").asPDF();
    if (!doc) throw new Error("Not a PDF file");
    return new PdfEditor(doc);
  }

  static blank(): PdfEditor {
    const doc = new mupdf.PDFDocument();
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, {}, ""));
    return new PdfEditor(doc);
  }

  needsPassword(): boolean {
    return this.doc.needsPassword();
  }

  unlock(password: string): boolean {
    return this.doc.authenticatePassword(password) !== 0;
  }

  get pageCount(): number {
    return this.doc.countPages();
  }

  /** Size of a page in points, after rotation. */
  pageSize(i: number): { width: number; height: number } {
    const [x0, y0, x1, y1] = this.doc.loadPage(i).getBounds();
    return { width: x1 - x0, height: y1 - y0 };
  }

  render(i: number, scale: number, withAnnots = true): RenderedPage {
    const page = this.doc.loadPage(i);
    const pix = page.toPixmap([scale, 0, 0, scale, 0, 0], mupdf.ColorSpace.DeviceRGB, false, withAnnots);
    const width = pix.getWidth();
    const height = pix.getHeight();
    const rgb = pix.getPixels();
    const n = pix.getNumberOfComponents();
    const out = new Uint8ClampedArray(width * height * 4);
    for (let s = 0, d = 0; d < out.length; s += n, d += 4) {
      out[d] = rgb[s];
      out[d + 1] = rgb[s + 1];
      out[d + 2] = rgb[s + 2];
      out[d + 3] = 255;
    }
    pix.destroy();
    return { width, height, pixels: out };
  }

  // ---------------------------------------------------------------- text

  /** Lines of real (content stream) text on a page. */
  textLines(i: number): TextLine[] {
    return this.lineData(i).map(({ font: _font, ...line }) => line);
  }

  private lineData(i: number): LineData[] {
    const cached = this.lineCache.get(i);
    if (cached) return cached;

    const page = this.doc.loadPage(i);
    const stext = page.toStructuredText("preserve-whitespace,preserve-spans");
    const lines: LineData[] = [];
    let cur: LineData | null = null;
    let lineBox: Rect = [0, 0, 0, 0];
    let lineDir: Point = [1, 0];

    stext.walk({
      beginLine(bbox, _wmode, dir) {
        lineBox = bbox as Rect;
        lineDir = dir as Point;
        cur = null;
      },
      onChar(c, origin, font, size, _quad, color) {
        if (!cur) {
          cur = {
            index: lines.length,
            text: "",
            bbox: lineBox,
            origin: origin as Point,
            dir: lineDir,
            size,
            color: toRGB(color),
            font,
            fontName: cleanFontName(font.getName()),
            bold: font.isBold(),
            italic: font.isItalic(),
            serif: font.isSerif(),
            mono: font.isMono(),
          };
          lines.push(cur);
        }
        cur.text += c;
      },
      endLine() {
        cur = null;
      },
    });
    stext.destroy();

    for (const l of lines) l.text = l.text.replace(/\s+$/, "");
    const result = lines.filter((l) => l.text.length > 0).map((l, index) => ({ ...l, index }));
    this.lineCache.set(i, result);
    return result;
  }

  /**
   * Replace a line of existing text in place: the original glyphs are removed
   * from the content stream (not just covered) and the new text is written at
   * the same baseline, in the same font, size and color when possible.
   */
  replaceLine(pageIndex: number, lineIndex: number, newText: string): void {
    const line = this.lineData(pageIndex)[lineIndex];
    if (!line) throw new Error("Line not found");
    if (newText === line.text) return;

    this.op("Edit text", () => {
      const page = this.doc.loadPage(pageIndex);
      const [x0, y0, x1, y1] = line.bbox;
      const h = y1 - y0;
      // Use the middle band of the line so neighbouring lines stay untouched.
      this.removeArea(page, [x0 + 0.5, y0 + h * 0.3, x1 - 0.5, y1 - h * 0.3], false);
      if (newText.trim()) {
        this.writeText(page, line.origin, line.dir, newText, line.size, line.color, line.font, line);
      }
    });
    this.invalidate(pageIndex);
  }

  /** Add a new line of text at a baseline point. */
  addText(pageIndex: number, origin: Point, text: string, size: number, color: RGB, style: FontStyle = {}): void {
    if (!text.trim()) return;
    this.op("Add text", () => {
      const page = this.doc.loadPage(pageIndex);
      this.writeText(page, origin, [1, 0], text, size, color, null, style);
    });
    this.invalidate(pageIndex);
  }

  private writeText(
    page: mupdf.PDFPage,
    origin: Point,
    dir: Point,
    text: string,
    size: number,
    color: RGB,
    preferred: mupdf.Font | null,
    style: FontStyle,
  ): void {
    const chars = [...text];
    let font = preferred && canEncode(preferred, chars) ? preferred : null;
    if (!font) font = new mupdf.Font(standardFontFor(style));
    if (!canEncode(font, chars)) {
      // Standard fonts only cover Latin; fall back to a font with wide coverage.
      font = new mupdf.Font("Noto Sans");
    }

    const fontRef = this.fontRef(font);
    const pageObj = page.getObject();
    let res = pageObj.get("Resources");
    if (res.isNull()) {
      const inherited = pageObj.getInheritable("Resources");
      // Give the page its own Resources so we don't touch shared parents.
      res = this.doc.newDictionary();
      if (!inherited.isNull()) inherited.forEach((v, k) => res.put(k, v));
      pageObj.put("Resources", res);
    }
    let fonts = res.get("Font");
    if (fonts.isNull()) {
      res.put("Font", this.doc.newDictionary());
      fonts = res.get("Font");
    }
    let name: string;
    do name = `${EDIT_FONT_PREFIX}${++this.fontCounter}`;
    while (!fonts.get(name).isNull());
    fonts.put(name, fontRef);

    const hex = chars.map((c) => font.encodeCharacter(c).toString(16).padStart(4, "0")).join("");
    const inv = invert(page.getTransform());
    const [dx, dy] = dir;
    const content =
      `q ${nums(inv)} cm BT /${name} ${num(size)} Tf ${nums(color)} rg ` +
      `${nums([dx, dy, dy, -dx, origin[0], origin[1]])} Tm <${hex}> Tj ET Q\n`;

    this.appendContent(page, content);
  }

  private fontRef(font: mupdf.Font): mupdf.PDFObject {
    const key = font.getName();
    let ref = this.fontRefs.get(key);
    if (!ref) {
      ref = this.doc.addFont(font);
      this.fontRefs.set(key, ref);
    }
    return ref;
  }

  /** Append a content stream, wrapping the original ones in q/Q once. */
  private appendContent(page: mupdf.PDFPage, content: string): void {
    const pageObj = page.getObject();
    const existing = pageObj.get("Contents");
    const streams: mupdf.PDFObject[] = [];
    if (existing.isArray()) existing.forEach((s) => streams.push(s));
    else if (!existing.isNull()) streams.push(existing);

    const wrapped = streams.length > 0 && streams[0].readStream().asString() === WRAP_MARKER;
    const arr = this.doc.newArray();
    if (!wrapped) arr.push(this.doc.addStream(WRAP_MARKER, {}));
    for (const s of streams) arr.push(s);
    if (!wrapped) arr.push(this.doc.addStream("Q\n", {}));
    arr.push(this.doc.addStream(content, {}));
    pageObj.put("Contents", arr);
  }

  /** Really remove page content inside a rect (redaction without black box). */
  private removeArea(page: mupdf.PDFPage, rect: Rect, everything: boolean): void {
    const annot = page.createAnnotation("Redact");
    annot.setRect(rect);
    page.applyRedactions(
      false,
      everything ? mupdf.PDFPage.REDACT_IMAGE_PIXELS : mupdf.PDFPage.REDACT_IMAGE_NONE,
      everything ? mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED : mupdf.PDFPage.REDACT_LINE_ART_NONE,
      mupdf.PDFPage.REDACT_TEXT_REMOVE,
    );
  }

  // ------------------------------------------------------- annotations etc.

  /** Permanently erase everything (text, images, drawings) inside a rect. */
  eraseArea(pageIndex: number, rect: Rect): void {
    this.op("Erase area", () => this.removeArea(this.doc.loadPage(pageIndex), normRect(rect), true));
    this.invalidate(pageIndex);
  }

  addInk(pageIndex: number, strokes: Point[][], color: RGB, width: number): void {
    this.op("Draw", () => {
      const page = this.doc.loadPage(pageIndex);
      const a = page.createAnnotation("Ink");
      a.setInkList(strokes);
      a.setColor(color);
      a.setBorderWidth(width);
      a.update();
    });
  }

  /** Highlight the text between two points. Returns false if no text was hit. */
  addHighlight(pageIndex: number, from: Point, to: Point, color: RGB): boolean {
    const page = this.doc.loadPage(pageIndex);
    const stext = page.toStructuredText("");
    const quads = stext.highlight(from, to);
    stext.destroy();
    if (!quads.length) return false;
    this.op("Highlight", () => {
      const a = page.createAnnotation("Highlight");
      a.setQuadPoints(quads);
      a.setColor(color);
      a.update();
    });
    return true;
  }

  addRectangle(pageIndex: number, rect: Rect, color: RGB, width: number): void {
    this.op("Rectangle", () => {
      const a = this.doc.loadPage(pageIndex).createAnnotation("Square");
      a.setRect(normRect(rect));
      a.setColor(color);
      a.setBorderWidth(width);
      a.update();
    });
  }

  addImage(pageIndex: number, rect: Rect, data: Uint8Array): void {
    this.op("Image", () => {
      const a = this.doc.loadPage(pageIndex).createAnnotation("Stamp");
      a.setRect(normRect(rect));
      a.setStampImage(new mupdf.Image(data));
      a.update();
    });
  }

  annotations(pageIndex: number): AnnotInfo[] {
    return this.doc
      .loadPage(pageIndex)
      .getAnnotations()
      .map((a, index) => ({ index, type: a.getType(), bbox: a.getBounds() as Rect }))
      .filter((a) => a.type !== "Popup" && a.type !== "Link");
  }

  deleteAnnotation(pageIndex: number, annotIndex: number): void {
    this.op("Delete annotation", () => {
      const page = this.doc.loadPage(pageIndex);
      const annot = page.getAnnotations()[annotIndex];
      if (annot) page.deleteAnnotation(annot);
    });
  }

  // ---------------------------------------------------------------- pages

  rotatePage(i: number, delta: 90 | -90): void {
    this.op("Rotate page", () => {
      const obj = this.doc.findPage(i);
      const cur = obj.getInheritable("Rotate");
      const deg = cur.isNull() ? 0 : cur.asNumber();
      obj.put("Rotate", (((deg + delta) % 360) + 360) % 360);
    });
    this.invalidateAll();
  }

  deletePage(i: number): void {
    if (this.pageCount <= 1) throw new Error("A PDF needs at least one page");
    this.op("Delete page", () => this.doc.deletePage(i));
    this.invalidateAll();
  }

  movePage(from: number, to: number): void {
    if (from === to) return;
    const order = [...Array(this.pageCount).keys()];
    const [p] = order.splice(from, 1);
    order.splice(to, 0, p);
    this.op("Move page", () => this.doc.rearrangePages(order));
    this.invalidateAll();
  }

  insertBlankPage(at: number): void {
    const { width, height } = this.pageSize(Math.max(0, Math.min(at, this.pageCount - 1)));
    this.op("Insert page", () => this.doc.insertPage(at, this.doc.addPage([0, 0, width, height], 0, {}, "")));
    this.invalidateAll();
  }

  /** Append all pages of another PDF. */
  merge(data: Uint8Array | ArrayBuffer): void {
    const src = mupdf.Document.openDocument(data, "application/pdf").asPDF();
    if (!src) throw new Error("Not a PDF file");
    this.op("Merge PDF", () => {
      const map = this.doc.newGraftMap();
      for (let i = 0; i < src.countPages(); i++) map.graftPage(-1, src, i);
    });
    src.destroy();
    this.invalidateAll();
  }

  // --------------------------------------------------------- undo / save

  canUndo(): boolean {
    return this.doc.canUndo();
  }
  canRedo(): boolean {
    return this.doc.canRedo();
  }
  undo(): void {
    if (this.canUndo()) this.doc.undo();
    this.invalidateAll();
  }
  redo(): void {
    if (this.canRedo()) this.doc.redo();
    this.invalidateAll();
  }

  save(): Uint8Array {
    const buf = this.doc.saveToBuffer("garbage=compact,compress,compress-fonts");
    const bytes = buf.asUint8Array().slice();
    buf.destroy();
    return bytes;
  }

  private op(name: string, fn: () => void): void {
    this.doc.beginOperation(name);
    try {
      fn();
      this.doc.endOperation();
    } catch (e) {
      this.doc.abandonOperation();
      throw e;
    }
  }

  private invalidate(i: number): void {
    this.lineCache.delete(i);
  }
  private invalidateAll(): void {
    this.lineCache.clear();
  }
}

// ------------------------------------------------------------------ helpers

export interface FontStyle {
  bold?: boolean;
  italic?: boolean;
  serif?: boolean;
  mono?: boolean;
}

function standardFontFor({ bold, italic, serif, mono }: FontStyle): string {
  if (mono) return `Courier${bold || italic ? "-" : ""}${bold ? "Bold" : ""}${italic ? "Oblique" : ""}`;
  if (serif) {
    if (bold && italic) return "Times-BoldItalic";
    return bold ? "Times-Bold" : italic ? "Times-Italic" : "Times-Roman";
  }
  return `Helvetica${bold || italic ? "-" : ""}${bold ? "Bold" : ""}${italic ? "Oblique" : ""}`;
}

function canEncode(font: mupdf.Font, chars: string[]): boolean {
  return chars.every((c) => c === " " || font.encodeCharacter(c) > 0);
}

/** "ABCDEF+Calibri-Bold" -> "Calibri-Bold" */
function cleanFontName(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, "");
}

function toRGB(c: number[]): RGB {
  if (c.length === 3) return [c[0], c[1], c[2]];
  if (c.length === 1) return [c[0], c[0], c[0]];
  if (c.length === 4) {
    const k = c[3];
    return [(1 - c[0]) * (1 - k), (1 - c[1]) * (1 - k), (1 - c[2]) * (1 - k)];
  }
  return [0, 0, 0];
}

function invert(m: number[]): number[] {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  const ia = d / det, ib = -b / det, ic = -c / det, id = a / det;
  return [ia, ib, ic, id, -e * ia - f * ic, -e * ib - f * id];
}

function normRect([x0, y0, x1, y1]: Rect): Rect {
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

const num = (n: number) => String(Math.round(n * 10000) / 10000);
const nums = (a: number[]) => a.map(num).join(" ");
