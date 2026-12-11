import {
  createElement,
  createIcons,
  ArrowDown,
  ArrowUp,
  Download,
  Eraser,
  FilePlus2,
  Files,
  FolderOpen,
  Highlighter,
  ImagePlus,
  MousePointer2,
  Pencil,
  Redo2,
  RotateCw,
  Square,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  type IconNode,
} from "lucide";

const icons = {
  ArrowDown, ArrowUp, Download, Eraser, FilePlus2, Files, FolderOpen, Highlighter, ImagePlus,
  MousePointer2, Pencil, Redo2, RotateCw, Square, TextCursorInput, Trash2, Type, Undo2, X, ZoomIn, ZoomOut,
};

const byKebab: Record<string, IconNode> = {
  x: X,
  "rotate-cw": RotateCw,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  "trash-2": Trash2,
};

/** Replace every <i data-lucide="..."> in the static HTML with an SVG. */
export function renderStaticIcons(): void {
  createIcons({ icons });
}

/** Create a single icon element for dynamic UI. */
export function icon(name: keyof typeof byKebab): SVGElement {
  return createElement(byKebab[name]) as unknown as SVGElement;
}
