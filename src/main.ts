import "./style.css";
import type { PdfEditor, RGB } from "./core/editor";
import { renderStaticIcons } from "./ui/icons";
import { Sidebar } from "./ui/sidebar";
import { Viewer, type Tool } from "./ui/viewer";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

renderStaticIcons();

// MuPDF (~10 MB of WebAssembly) is loaded lazily so the page shows instantly.
// Start fetching it in the background right away.
const core = import("./core/editor");

let editor: PdfEditor | null = null;
let fileName = "document.pdf";
let tool: Tool = "select";
let dirty = false;
let currentPage = 0;

const viewer = new Viewer($("viewer"), $("pages"), {
  tool: () => tool,
  color: () => hexToRgb($<HTMLInputElement>("color").value),
  size: () => Number($<HTMLSelectElement>("size").value),
  onPageEdited(page) {
    dirty = true;
    viewer.refreshPage(page);
    sidebar.refreshPage(page);
    updateButtons();
  },
  onError: showError,
  onCurrentPage: (page) => {
    currentPage = page;
    sidebar.setCurrent(page);
  },
  pickImage: () => pickFile($<HTMLInputElement>("image-input")),
});

const sidebar = new Sidebar($("sidebar"), $("thumbs"), {
  onSelect: (page) => viewer.scrollToPage(page),
  onRotate: (page) => structural(() => editor!.rotatePage(page, 90)),
  onMove: (page, to) => structural(() => editor!.movePage(page, to)),
  onDelete: (page) => structural(() => editor!.deletePage(page)),
});

// ------------------------------------------------------------ open / save

async function openBytes(data: Uint8Array, name: string): Promise<void> {
  await busy(async () => {
    const { PdfEditor } = await core;
    const next = PdfEditor.open(data);
    if (next.needsPassword()) {
      const password = prompt(`"${name}" is password protected. Password:`);
      if (password === null || !next.unlock(password)) throw new Error("Wrong password");
    }
    editor = next;
    fileName = name.replace(/\.pdf$/i, "") + ".pdf";
    dirty = false;
    document.body.classList.add("has-doc");
    $("empty").hidden = true;
    document.title = `${fileName} · PDF Editor`;
    sidebar.setDocument(editor);
    viewer.setDocument(editor);
    viewer.fitWidth();
    currentPage = 0;
    setTool("edit");
    updateButtons();
  });
}

async function openFile(file: File): Promise<void> {
  if (dirty && !confirm("Discard your unsaved changes?")) return;
  await openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

function download(): void {
  if (!editor) return;
  try {
    const bytes = editor.save();
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    dirty = false;
    toast("Downloaded " + fileName);
  } catch (err) {
    showError(err);
  }
}

// ------------------------------------------------------------ edits

/** An edit that may change the number, order or size of pages. */
function structural(fn: () => void): void {
  if (!editor) return;
  try {
    fn();
    dirty = true;
    viewer.rebuild();
    sidebar.rebuild();
    updateButtons();
  } catch (err) {
    showError(err);
  }
}

function setTool(next: Tool): void {
  tool = next;
  document.querySelectorAll<HTMLButtonElement>("#tools button").forEach((b) => b.classList.toggle("active", b.dataset.tool === next));
  const viewerEl = $("viewer");
  viewerEl.className = `viewer tool-${next}`;
  viewer.refreshOverlays();
  const hints: Partial<Record<Tool, string>> = {
    edit: "Click any line of text to edit it",
    text: "Click where you want to add text",
    highlight: "Drag across text to highlight it",
    image: "Click where the image should go",
    erase: "Drag over an area to remove its content permanently",
    select: "Click an annotation to select it, then press Delete",
  };
  if (!editor) return;
  if (next === "edit" && !hasEditableText()) {
    toast("No editable text on this page. It is probably a scanned image, so you can only add content on top.", true);
  } else if (hints[next]) toast(hints[next]!);
}

function updateButtons(): void {
  $<HTMLButtonElement>("undo").disabled = !editor?.canUndo();
  $<HTMLButtonElement>("redo").disabled = !editor?.canRedo();
  $<HTMLButtonElement>("download").disabled = !editor;
  $("zoom-label").textContent = `${Math.round(viewer.getZoom() * 100)}%`;
}

// ------------------------------------------------------------ wiring

$("open").onclick = $("empty-open").onclick = async () => {
  const input = $<HTMLInputElement>("file-input");
  input.value = "";
  input.click();
};
$<HTMLInputElement>("file-input").onchange = (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) openFile(file);
};
$("sample").onclick = async () => {
  const res = await fetch(`${import.meta.env.BASE_URL}sample.pdf`);
  await openBytes(new Uint8Array(await res.arrayBuffer()), "sample.pdf");
};
$("download").onclick = download;
$("undo").onclick = () => structural(() => editor!.undo());
$("redo").onclick = () => structural(() => editor!.redo());
$("zoom-in").onclick = () => zoomBy(1.2);
$("zoom-out").onclick = () => zoomBy(1 / 1.2);
$("add-page").onclick = () => structural(() => editor!.insertBlankPage(editor!.pageCount));
$("merge").onclick = async () => {
  const data = await pickFile($<HTMLInputElement>("merge-input"));
  if (data) await busy(async () => structural(() => editor!.merge(data)));
};

document.querySelectorAll<HTMLButtonElement>("#tools button").forEach((b) => {
  b.onclick = () => setTool(b.dataset.tool as Tool);
});

function zoomBy(f: number): void {
  if (!editor) return;
  viewer.setZoom(viewer.getZoom() * f);
  updateButtons();
}

const shortcuts: Record<string, Tool> = { v: "select", e: "edit", t: "text", d: "draw", h: "highlight", r: "rect", i: "image", x: "erase" };

document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if (target.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(target.tagName)) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  if (mod && key === "z") {
    e.preventDefault();
    structural(() => (e.shiftKey ? editor!.redo() : editor!.undo()));
  } else if (mod && key === "y") {
    e.preventDefault();
    structural(() => editor!.redo());
  } else if (mod && key === "s") {
    e.preventDefault();
    download();
  } else if (mod && key === "o") {
    e.preventDefault();
    $("open").click();
  } else if (mod && (key === "=" || key === "+")) {
    e.preventDefault();
    zoomBy(1.2);
  } else if (mod && key === "-") {
    e.preventDefault();
    zoomBy(1 / 1.2);
  } else if ((key === "delete" || key === "backspace") && viewer.deleteSelection()) {
    e.preventDefault();
  } else if (!mod && !e.altKey && shortcuts[key] && editor) {
    setTool(shortcuts[key]);
  }
});

// Drag and drop anywhere
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  if (++dragDepth === 1) document.body.classList.add("dragging");
});
window.addEventListener("dragleave", () => {
  if (--dragDepth === 0) document.body.classList.remove("dragging");
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
  if (file) openFile(file);
  else showError(new Error("Please drop a PDF file"));
});

window.addEventListener("beforeunload", (e) => {
  if (dirty) e.preventDefault();
});

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => editor && viewer.rebuild(), 200);
});

// ------------------------------------------------------------ helpers

function pickFile(input: HTMLInputElement): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    input.value = "";
    input.onchange = async () => {
      const f = input.files?.[0];
      resolve(f ? new Uint8Array(await f.arrayBuffer()) : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

async function busy(fn: () => Promise<void>): Promise<void> {
  const el = $("loading");
  const timer = setTimeout(() => el.classList.add("show"), 150);
  try {
    await fn();
  } catch (err) {
    showError(err);
  } finally {
    clearTimeout(timer);
    el.classList.remove("show");
  }
}

let toastTimer = 0;
function toast(msg: string, error = false): void {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("error", error);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), error ? 5000 : 2500);
}

function showError(err: unknown): void {
  console.error(err);
  toast(err instanceof Error ? err.message : String(err), true);
}

function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** True if the current page (or any page, for short docs) has real text. */
function hasEditableText(): boolean {
  if (!editor) return false;
  if (editor.textLines(currentPage).length > 0) return true;
  for (let i = 0; i < Math.min(editor.pageCount, 5); i++) if (editor.textLines(i).length > 0) return true;
  return false;
}
