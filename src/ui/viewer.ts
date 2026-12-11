/**
 * Viewer: renders the pages of the open document and turns pointer input on
 * each page into editing operations, depending on the active tool.
 */
import type { PdfEditor, Point, Rect, RGB, TextLine } from "../core/editor";
import { icon } from "./icons";

export type Tool = "select" | "edit" | "text" | "draw" | "highlight" | "rect" | "image" | "erase";

export interface ViewerOptions {
  tool(): Tool;
  color(): RGB;
  size(): number;
  /** Called after an edit that only touched one page. */
  onPageEdited(page: number): void;
  onError(err: unknown): void;
  onCurrentPage(page: number): void;
  pickImage(): Promise<Uint8Array | null>;
}

const HIGHLIGHT: RGB = [1, 0.85, 0.1];
const SVG_NS = "http://www.w3.org/2000/svg";

class PageView {
  el = document.createElement("div");
  canvas = document.createElement("canvas");
  overlay = document.createElement("div");
  svg = document.createElementNS(SVG_NS, "svg");
  dirty = true;
  visible = false;
  constructor(public index: number) {
    this.el.className = "page";
    this.el.dataset.page = String(index);
    this.overlay.className = "overlay";
    this.overlay.append(this.svg);
    this.el.append(this.canvas, this.overlay);
  }
}

export class Viewer {
  private editor: PdfEditor | null = null;
  private views: PageView[] = [];
  private zoom = 1;
  private observer: IntersectionObserver;
  private activeEditor: HTMLElement | null = null;
  private selected: { page: number; annot: number } | null = null;

  constructor(
    private scroller: HTMLElement,
    private container: HTMLElement,
    private opts: ViewerOptions,
  ) {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const view = this.views[Number((e.target as HTMLElement).dataset.page)];
          if (!view) continue;
          view.visible = e.isIntersecting;
          if (view.visible && view.dirty) this.renderPage(view);
        }
        this.reportCurrentPage();
      },
      { root: scroller, rootMargin: "400px 0px" },
    );
    scroller.addEventListener("scroll", () => this.reportCurrentPage(), { passive: true });
  }

  setDocument(editor: PdfEditor | null): void {
    this.editor = editor;
    this.rebuild();
    this.scroller.scrollTop = 0;
  }

  getZoom(): number {
    return this.zoom;
  }

  setZoom(zoom: number): void {
    const anchor = this.scroller.scrollTop / Math.max(1, this.scroller.scrollHeight);
    this.zoom = Math.min(4, Math.max(0.25, zoom));
    this.rebuild();
    this.scroller.scrollTop = anchor * this.scroller.scrollHeight;
  }

  /** Fit the first page to the available width. */
  fitWidth(): void {
    if (!this.editor) return;
    const { width } = this.editor.pageSize(0);
    this.setZoom(Math.min(1.5, (this.scroller.clientWidth - 64) / width));
  }

  /** Recreate all page elements (after page structure changes or zoom). */
  rebuild(): void {
    this.closeEditor(false);
    this.selected = null;
    this.observer.disconnect();
    this.container.replaceChildren();
    this.views = [];
    if (!this.editor) return;
    for (let i = 0; i < this.editor.pageCount; i++) {
      const view = new PageView(i);
      const { width, height } = this.editor.pageSize(i);
      view.el.style.width = `${width * this.zoom}px`;
      view.el.style.height = `${height * this.zoom}px`;
      this.bindPointer(view);
      this.container.append(view.el);
      this.views.push(view);
      this.observer.observe(view.el);
    }
  }

  /** Re-render one page after its content changed. */
  refreshPage(i: number): void {
    const view = this.views[i];
    if (!view) return;
    view.dirty = true;
    if (view.visible) this.renderPage(view);
  }

  /** Rebuild overlays for the current tool without re-rendering pixels. */
  refreshOverlays(): void {
    this.closeEditor(false);
    this.selected = null;
    for (const v of this.views) if (!v.dirty) this.buildOverlay(v);
  }

  scrollToPage(i: number): void {
    this.views[i]?.el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** Delete the selected annotation, if any. Returns true if handled. */
  deleteSelection(): boolean {
    if (!this.selected || !this.editor) return false;
    const { page, annot } = this.selected;
    this.editor.deleteAnnotation(page, annot);
    this.selected = null;
    this.opts.onPageEdited(page);
    return true;
  }

  isEditingText(): boolean {
    return this.activeEditor !== null;
  }

  // ------------------------------------------------------------ rendering

  private renderPage(view: PageView): void {
    if (!this.editor) return;
    const scale = this.zoom * (window.devicePixelRatio || 1);
    const { width, height, pixels } = this.editor.render(view.index, scale);
    view.canvas.width = width;
    view.canvas.height = height;
    view.canvas.getContext("2d")!.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    view.dirty = false;
    this.buildOverlay(view);
  }

  private buildOverlay(view: PageView): void {
    if (!this.editor) return;
    view.overlay.querySelectorAll(".line, .annot, .editor").forEach((n) => n.remove());
    view.svg.replaceChildren();
    const tool = this.opts.tool();

    if (tool === "edit") {
      for (const line of this.editor.textLines(view.index)) {
        const el = document.createElement("div");
        el.className = "line";
        this.place(el, line.bbox);
        el.title = `${line.fontName}, ${round(line.size)}pt`;
        el.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
          this.editLine(view, line);
        });
        view.overlay.append(el);
      }
    }

    if (tool === "select") {
      for (const a of this.editor.annotations(view.index)) {
        const el = document.createElement("div");
        el.className = "annot";
        el.title = a.type;
        this.place(el, a.bbox);
        const remove = document.createElement("button");
        remove.className = "remove";
        remove.title = "Delete";
        remove.append(icon("x"));
        remove.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          this.selected = { page: view.index, annot: a.index };
          this.deleteSelection();
        });
        el.append(remove);
        el.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          view.overlay.ownerDocument.querySelectorAll(".annot.selected").forEach((n) => n.classList.remove("selected"));
          el.classList.add("selected");
          this.selected = { page: view.index, annot: a.index };
        });
        view.overlay.append(el);
      }
    }
  }

  private place(el: HTMLElement, [x0, y0, x1, y1]: Rect): void {
    const z = this.zoom;
    el.style.left = `${x0 * z}px`;
    el.style.top = `${y0 * z}px`;
    el.style.width = `${(x1 - x0) * z}px`;
    el.style.height = `${(y1 - y0) * z}px`;
  }

  // ------------------------------------------------------------ text editing

  private editLine(view: PageView, line: TextLine): void {
    this.closeEditor(true);
    const z = this.zoom;
    const [x0, y0, x1, y1] = line.bbox;
    const el = this.createEditor(line.text, {
      left: x0 * z,
      top: y0 * z,
      minWidth: (x1 - x0) * z,
      lineHeight: (y1 - y0) * z,
      fontSize: line.size * z,
      color: line.color,
      background: this.sampleBackground(view, line.bbox),
      family: line.mono ? "Courier New, monospace" : line.serif ? "Times New Roman, Times, serif" : "Helvetica, Arial, sans-serif",
      bold: line.bold,
      italic: line.italic,
    });
    view.overlay.append(el);
    this.focusEnd(el);
    this.activeEditor = el;
    el.dataset.commit = "replace";
    el.addEventListener("pdf-commit", () => {
      const text = el.textContent ?? "";
      if (text !== line.text) {
        this.run(view.index, () => this.editor!.replaceLine(view.index, line.index, text));
      }
    });
  }

  private addTextAt(view: PageView, [x, y]: Point): void {
    this.closeEditor(true);
    const z = this.zoom;
    const size = this.opts.size();
    const color = this.opts.color();
    const el = this.createEditor("", {
      left: x * z,
      top: y * z,
      minWidth: 40,
      lineHeight: size * 1.2 * z,
      fontSize: size * z,
      color,
      background: "rgb(255 255 255 / 0.6)",
      family: "Helvetica, Arial, sans-serif",
      bold: false,
      italic: false,
    });
    view.overlay.append(el);
    el.focus();
    this.activeEditor = el;
    el.addEventListener("pdf-commit", () => {
      const text = el.textContent ?? "";
      // Baseline sits ~0.95em below the top of a 1.2em line box.
      if (text.trim()) this.run(view.index, () => this.editor!.addText(view.index, [x, y + size * 0.95], text, size, color));
    });
  }

  private createEditor(
    text: string,
    s: {
      left: number; top: number; minWidth: number; lineHeight: number; fontSize: number;
      color: RGB; background: string; family: string; bold: boolean; italic: boolean;
    },
  ): HTMLElement {
    const el = document.createElement("div");
    el.className = "editor";
    el.contentEditable = "plaintext-only";
    el.spellcheck = false;
    el.textContent = text;
    Object.assign(el.style, {
      left: `${s.left}px`,
      top: `${s.top}px`,
      minWidth: `${s.minWidth}px`,
      lineHeight: `${s.lineHeight}px`,
      fontSize: `${s.fontSize}px`,
      fontFamily: s.family,
      fontWeight: s.bold ? "700" : "400",
      fontStyle: s.italic ? "italic" : "normal",
      color: `rgb(${s.color.map((c) => Math.round(c * 255)).join(" ")})`,
      background: s.background,
    });
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        this.closeEditor(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.closeEditor(false);
      }
    });
    el.addEventListener("blur", () => {
      // Let a click on another line open its editor first.
      setTimeout(() => this.activeEditor === el && this.closeEditor(true), 0);
    });
    return el;
  }

  private closeEditor(commit: boolean): void {
    const el = this.activeEditor;
    if (!el) return;
    this.activeEditor = null;
    if (commit) el.dispatchEvent(new Event("pdf-commit"));
    el.remove();
  }

  private focusEnd(el: HTMLElement): void {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  /** Background color just left of a text line, so the editor blends in. */
  private sampleBackground(view: PageView, [x0, y0, , y1]: Rect): string {
    const scale = view.canvas.width / view.el.clientWidth || 1;
    const px = Math.max(0, Math.floor((x0 - 2) * this.zoom * scale));
    const py = Math.floor(((y0 + y1) / 2) * this.zoom * scale);
    try {
      const [r, g, b] = view.canvas.getContext("2d")!.getImageData(px, py, 1, 1).data;
      return `rgb(${r} ${g} ${b})`;
    } catch {
      return "#fff";
    }
  }

  // ------------------------------------------------------------ pointer tools

  private toPage(view: PageView, e: PointerEvent): Point {
    const r = view.overlay.getBoundingClientRect();
    return [(e.clientX - r.left) / this.zoom, (e.clientY - r.top) / this.zoom];
  }

  private bindPointer(view: PageView): void {
    view.overlay.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !this.editor) return;
      const tool = this.opts.tool();
      const start = this.toPage(view, e);
      this.selected = null;
      document.querySelectorAll(".annot.selected").forEach((n) => n.classList.remove("selected"));

      if (tool === "text") {
        e.preventDefault();
        this.addTextAt(view, start);
        return;
      }
      if (tool === "image") {
        this.insertImage(view, start);
        return;
      }
      if (tool === "select" || tool === "edit") {
        this.closeEditor(true);
        return;
      }

      // Drag tools: draw / highlight / rect / erase
      e.preventDefault();
      view.overlay.setPointerCapture(e.pointerId);
      const z = this.zoom;
      const color = this.opts.color();
      const css = tool === "erase" ? "#dc2626" : tool === "highlight" ? "rgb(250 204 21)" : rgbCss(color);
      const points: Point[] = [start];
      let shape: SVGElement;
      if (tool === "draw") {
        shape = document.createElementNS(SVG_NS, "polyline");
        shape.setAttribute("fill", "none");
        shape.setAttribute("stroke", css);
        shape.setAttribute("stroke-width", String(this.strokeWidth() * z));
        shape.setAttribute("stroke-linecap", "round");
        shape.setAttribute("stroke-linejoin", "round");
      } else {
        shape = document.createElementNS(SVG_NS, "rect");
        shape.setAttribute("fill", tool === "highlight" ? "rgb(250 204 21 / 0.35)" : tool === "erase" ? "rgb(220 38 38 / 0.08)" : "none");
        shape.setAttribute("stroke", css);
        shape.setAttribute("stroke-width", tool === "rect" ? String(this.strokeWidth() * z) : "1.5");
        if (tool === "erase") shape.setAttribute("stroke-dasharray", "6 4");
      }
      view.svg.append(shape);

      const update = () => {
        if (tool === "draw") {
          shape.setAttribute("points", points.map(([x, y]) => `${x * z},${y * z}`).join(" "));
        } else {
          const [a, b] = [points[0], points[points.length - 1]];
          shape.setAttribute("x", String(Math.min(a[0], b[0]) * z));
          shape.setAttribute("y", String(Math.min(a[1], b[1]) * z));
          shape.setAttribute("width", String(Math.abs(b[0] - a[0]) * z));
          shape.setAttribute("height", String(Math.abs(b[1] - a[1]) * z));
        }
      };
      update();

      const move = (ev: PointerEvent) => {
        const p = this.toPage(view, ev);
        if (tool === "draw") points.push(p);
        else points[1] = p;
        update();
      };
      const up = (ev: PointerEvent) => {
        view.overlay.removeEventListener("pointermove", move);
        view.overlay.removeEventListener("pointerup", up);
        view.overlay.removeEventListener("pointercancel", up);
        shape.remove();
        if (ev.type === "pointercancel") return;
        const end = points[points.length - 1];
        const rect: Rect = [start[0], start[1], end[0], end[1]];
        const tiny = Math.abs(end[0] - start[0]) < 3 || Math.abs(end[1] - start[1]) < 3;
        this.run(view.index, () => {
          if (tool === "draw" && points.length > 1) this.editor!.addInk(view.index, [points], color, this.strokeWidth());
          else if (tool === "rect" && !tiny) this.editor!.addRectangle(view.index, rect, color, this.strokeWidth());
          else if (tool === "erase" && !tiny) this.editor!.eraseArea(view.index, rect);
          else if (tool === "highlight") {
            if (!this.editor!.addHighlight(view.index, start, end, HIGHLIGHT)) throw new Error("Drag across text to highlight it");
          } else return false;
        });
      };
      view.overlay.addEventListener("pointermove", move);
      view.overlay.addEventListener("pointerup", up);
      view.overlay.addEventListener("pointercancel", up);
    });
  }

  private async insertImage(view: PageView, [x, y]: Point): Promise<void> {
    const data = await this.opts.pickImage();
    if (!data || !this.editor) return;
    try {
      const bitmap = await createImageBitmap(new Blob([data as Uint8Array<ArrayBuffer>]));
      const page = this.editor.pageSize(view.index);
      // Images default to 1px = 0.75pt, capped to 40% of the page width.
      let w = bitmap.width * 0.75;
      let h = bitmap.height * 0.75;
      const max = page.width * 0.4;
      if (w > max) [w, h] = [max, (h * max) / w];
      bitmap.close();
      this.run(view.index, () => this.editor!.addImage(view.index, [x, y, x + w, y + h], data));
    } catch (err) {
      this.opts.onError(err);
    }
  }

  private strokeWidth(): number {
    return Math.max(1, Math.round(this.opts.size() / 6));
  }

  /** Run an edit; returning false from fn means "nothing happened". */
  private run(page: number, fn: () => void | false): void {
    try {
      if (fn() === false) return;
      this.opts.onPageEdited(page);
    } catch (err) {
      this.opts.onError(err);
    }
  }

  private reportCurrentPage(): void {
    const mid = this.scroller.getBoundingClientRect().top + this.scroller.clientHeight / 3;
    for (const v of this.views) {
      const r = v.el.getBoundingClientRect();
      if (r.bottom >= mid) {
        this.opts.onCurrentPage(v.index);
        return;
      }
    }
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
const rgbCss = (c: RGB) => `rgb(${c.map((v) => Math.round(v * 255)).join(" ")})`;
