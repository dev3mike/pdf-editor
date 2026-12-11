/**
 * Sidebar: page thumbnails with rotate / move / delete actions.
 */
import type { PdfEditor } from "../core/editor";
import { icon } from "./icons";

export interface SidebarOptions {
  onSelect(page: number): void;
  onRotate(page: number): void;
  onMove(page: number, to: number): void;
  onDelete(page: number): void;
}

const THUMB_WIDTH = 120;

export class Sidebar {
  private editor: PdfEditor | null = null;
  private items: { el: HTMLElement; canvas: HTMLCanvasElement; dirty: boolean; visible: boolean }[] = [];
  private observer: IntersectionObserver;
  private current = 0;

  constructor(
    private root: HTMLElement,
    private list: HTMLElement,
    private opts: SidebarOptions,
  ) {
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const i = Number((e.target as HTMLElement).dataset.page);
          const item = this.items[i];
          if (!item) continue;
          item.visible = e.isIntersecting;
          if (item.visible && item.dirty) this.renderThumb(i);
        }
      },
      { root: list, rootMargin: "200px 0px" },
    );
  }

  setDocument(editor: PdfEditor | null): void {
    this.editor = editor;
    this.root.hidden = !editor;
    this.rebuild();
  }

  rebuild(): void {
    this.observer.disconnect();
    this.list.replaceChildren();
    this.items = [];
    if (!this.editor) return;
    const count = this.editor.pageCount;
    for (let i = 0; i < count; i++) {
      const el = document.createElement("div");
      el.className = "thumb";
      el.dataset.page = String(i);
      const canvas = document.createElement("canvas");
      const { width, height } = this.editor.pageSize(i);
      canvas.style.width = `${THUMB_WIDTH}px`;
      canvas.style.height = `${(THUMB_WIDTH * height) / width}px`;
      const label = document.createElement("div");
      label.textContent = String(i + 1);

      const actions = document.createElement("div");
      actions.className = "actions";
      actions.append(
        this.button("rotate-cw", "Rotate", () => this.opts.onRotate(i)),
        this.button("arrow-up", "Move up", () => this.opts.onMove(i, i - 1), i === 0),
        this.button("arrow-down", "Move down", () => this.opts.onMove(i, i + 1), i === count - 1),
        this.button("trash-2", "Delete page", () => this.opts.onDelete(i), count === 1, "del"),
      );

      el.append(canvas, label, actions);
      el.addEventListener("click", () => this.opts.onSelect(i));
      this.list.append(el);
      this.items.push({ el, canvas, dirty: true, visible: false });
      this.observer.observe(el);
    }
    this.setCurrent(Math.min(this.current, count - 1));
  }

  refreshPage(i: number): void {
    const item = this.items[i];
    if (!item) return;
    item.dirty = true;
    if (item.visible) this.renderThumb(i);
  }

  setCurrent(i: number): void {
    this.items[this.current]?.el.classList.remove("current");
    this.current = i;
    const item = this.items[i];
    if (!item) return;
    item.el.classList.add("current");
    const r = item.el.getBoundingClientRect();
    const lr = this.list.getBoundingClientRect();
    if (r.top < lr.top || r.bottom > lr.bottom) item.el.scrollIntoView({ block: "nearest" });
  }

  private renderThumb(i: number): void {
    if (!this.editor) return;
    const { width } = this.editor.pageSize(i);
    const scale = (THUMB_WIDTH / width) * (window.devicePixelRatio || 1);
    const page = this.editor.render(i, scale);
    const canvas = this.items[i].canvas;
    canvas.width = page.width;
    canvas.height = page.height;
    canvas.getContext("2d")!.putImageData(new ImageData(page.pixels as Uint8ClampedArray<ArrayBuffer>, page.width, page.height), 0, 0);
    this.items[i].dirty = false;
  }

  private button(name: Parameters<typeof icon>[0], title: string, fn: () => void, disabled = false, cls = ""): HTMLButtonElement {
    const b = document.createElement("button");
    b.title = title;
    b.className = cls;
    b.disabled = disabled;
    b.append(icon(name));
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      fn();
    });
    return b;
  }
}
