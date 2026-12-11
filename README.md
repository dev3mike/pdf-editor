# PDF Editor

A minimal, private PDF editor that runs entirely in your browser.

**Live demo:** https://dev3mike.github.io/pdf-editor/

- **Real in-place text editing.** Click any line of text and change it. The old glyphs are removed from the PDF and the new text is written at the same position, in the same font, size and color. Nothing is just painted over.
- **Annotate.** Add text, draw, highlight, add rectangles and images.
- **Erase for real.** Removes text, images and drawings inside an area. This is a real redaction, not a white box.
- **Pages.** Rotate, reorder, delete, add blank pages and merge other PDFs.
- **Undo / redo** for everything.
- **Private.** Your files never leave your device. There is no server, no upload and no tracking.

Powered by [MuPDF](https://mupdf.com/) compiled to WebAssembly.

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
```

| Command | What it does |
|---|---|
| `npm run dev` | Start the dev server |
| `npm run build` | Type-check and build the static site into `dist/` |
| `npm run preview` | Serve the production build locally |
| `npm test` | Run the editing-core tests in Node |
| `npm run sample` | Regenerate `public/sample.pdf` |

## Keyboard shortcuts

| Key | Action |
|---|---|
| `V` `E` `T` `D` `H` `R` `I` `X` | Select, Edit text, Add text, Draw, Highlight, Rectangle, Image, Erase |
| `Enter` / `Esc` | Apply / cancel a text edit |
| `Delete` | Delete the selected annotation |
| `Ctrl/⌘ Z`, `Ctrl/⌘ Shift Z` | Undo, redo |
| `Ctrl/⌘ S` | Download |
| `Ctrl/⌘ O` | Open |

## How in-place text editing works

1. MuPDF extracts every line of text with its exact font, size, color and baseline.
2. When you edit a line, a redaction removes only that line's glyphs from the page's content stream. Backgrounds, images and vector art stay as they are.
3. The new text is written to a new content stream at the original baseline. The original embedded font is reused when it has all the characters you typed. Otherwise it falls back to the closest standard font (Helvetica, Times or Courier, with the matching weight and style).

The text really changes, so you can search, select and copy it in any PDF reader.

## Project structure

```
src/
  core/editor.ts   PdfEditor: all PDF operations (no DOM). Tested in Node.
  ui/viewer.ts     Page rendering, overlays and the editing tools
  ui/sidebar.ts    Page thumbnails and page actions
  ui/icons.ts      Lucide icons
  main.ts          App wiring: open/save, toolbar, shortcuts, drag & drop
  style.css
scripts/
  test-core.ts     Core tests (npm test)
  make-sample.mjs  Generates the sample PDF
```

## Deploy to GitHub Pages (free)

The repo includes `.github/workflows/deploy.yml`, which tests, builds and publishes the site on every push to `main`.

1. Push this repository to GitHub.
2. In the repo, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Push to `main`, or run the workflow from the **Actions** tab.

Your editor will be live at `https://<user>.github.io/<repo>/`.

The build uses relative paths, so it also works on Netlify, Cloudflare Pages or any static host.

## Known limitations

- Editing works one line at a time. Text does not reflow between lines or paragraphs.
- Edits to subset-embedded fonts that are missing a typed character fall back to a standard font for that line.
- MuPDF runs on the main thread. Moving it to a Web Worker would keep the UI smooth on very large files.
- The first load downloads about 5 MB (gzipped) of WebAssembly. Browsers cache it after that.

## Contributing

Issues and pull requests are welcome. Keep the core (`src/core`) free of DOM code and covered by `npm test`.

## License

[AGPL-3.0-or-later](LICENSE), as required by MuPDF. If you run a modified version as a public service, you must publish your source code.
