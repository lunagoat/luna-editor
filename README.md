# Luna Editor

A local, visual, drag-and-drop website editor for making your own weird personal website — shrines, wikis, portfolios, digital gardens, link pages, or whatever else you want to put on the internet.

Point it at **any directory**, design pages freely in your browser, and export clean, dependency-free static HTML/CSS/JS + media that you can host anywhere (GitHub Pages, Cloudflare Pages/Workers, Netlify, Neocities, Vercel, or any web server).

## Quick install

Install `luna-editor` and set up a brand-new (or existing) website directory in one command:

```sh
curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh -s -- ~/my-weird-site
```

Then start editing:

```sh
luna-editor ~/my-weird-site
```

Open **http://localhost:4397/editor** in your browser to edit, and **http://localhost:4397/** to view the live site.

> Want to install the CLI first and pick a folder later?
> ```sh
> curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh
> luna-editor ~/any-website-folder
> ```
>
> Or clone this repo locally and run:
> ```sh
> git clone https://github.com/lunagoat/luna-editor.git
> cd luna-editor
> ./install.sh ~/my-weird-site --name "My Corner" --start
> ```

## Requirements

- **Node.js 18+** and **npm**
- *Optional*: **Poppler** (`pdftohtml`) if you want to import PDFs into rich-text layers
- *Optional*: **FFmpeg / FFprobe** if you want automatic HEVC (H.265) MP4 → H.264 conversion

## What you get

- **Freeform visual canvas**: Drag, resize, rotate, snap, align, layer, copy/cut/paste, duplicate, and undo/redo text boxes, images, buttons, shapes, collapsible dropdowns, and video collages.
- **Rich text & PDFs**: Double-click any text box or button for headings, lists, links, highlights, text outlines/shadows, inline images, and local PDF import.
- **Backgrounds & drop shadows**: Solid colors, tiled GIFs, full-bleed photos, or muted looping MP4/WebM background videos. Shape-aware drop shadows on any layer.
- **Phone layouts**: Automatic mobile stacking in desktop reading order, or switch to manual mode to arrange phone layouts pixel-by-pixel.
- **Multi-page sites**: Create nested pages (`/about`, `/shrines/umineko`, etc.), duplicate pages, rename paths with automatic internal link updates, and jump anywhere with **Ctrl+K**.
- **Clean static output**: Zero runtime frameworks in the published site — just HTML, CSS, a tiny dropdown script (only included on pages that use dropdowns), and only the media files actually used by your pages.
- **Works with existing websites too**: Point `luna-editor` at an empty folder, a static site folder, or an existing Astro/LunaWiki project (`src/site.json` + `public/uploads/` is auto-detected without changing your files).

## CLI usage

```sh
# Start the local editor & live preview for a website directory
luna-editor ~/my-weird-site

# Initialize a directory without starting the server
luna-editor init ~/my-weird-site --name "My Weird Site" --domain example.com

# Initialize with Cloudflare Workers video range-request support too
luna-editor init ~/my-weird-site --cloudflare

# Build static files to the output directory (default: dist/)
luna-editor build ~/my-weird-site

# Custom port or auto-open browser
luna-editor ~/my-weird-site --port 5000 --open
```

## Configuration (`luna-editor.json`)

When you initialize a directory, `luna-editor` creates a small `luna-editor.json` file in that website directory:

```json
{
  "siteName": "My Weird Site",
  "domain": "",
  "dataFile": "site.json",
  "uploadsDir": "uploads",
  "outDir": "dist",
  "publishCommand": "",
  "autoBuild": true,
  "port": 4397
}
```

| Field | What it does |
| --- | --- |
| `siteName` | Shown in the editor header and browser `<title>` tags. |
| `domain` | Optional custom domain (e.g. `mysite.com`). Links to your domain normalize to relative paths. |
| `dataFile` | Path to the editable JSON draft inside your website directory (default `site.json`, or auto-detected `src/site.json`). |
| `uploadsDir` | Where uploaded images and videos are stored locally (unused files stay here for undo, and are filtered out of `dist/`). |
| `outDir` | Where static HTML, CSS, JS, and used media are built (default `dist`; set to `"."` to output directly into the root folder). |
| `publishCommand` | Optional shell command run when you click **Publish ↗** (e.g. `"npx wrangler deploy"`, `"netlify deploy --prod --dir=dist"`, or a git push script). Leave blank for static **Build site ↗** mode. |
| `autoBuild` | When `true` (default), pressing **Save draft** (`Ctrl+S`) also updates `outDir` immediately. |
| `port` | Preferred localhost port (automatically falls back to the next free port if busy). |

## Hosting your website

Every time you save or run `luna-editor build`, a ready-to-upload static site is generated in `dist/` (or your chosen `outDir`):

- **Neocities**: Upload the contents of `dist/` (or set `"publishCommand": "neocities push dist"`).
- **Netlify Drop / Netlify CLI**: Drag `dist/` to Netlify Drop, or set `"publishCommand": "netlify deploy --prod --dir=dist"`.
- **Cloudflare Workers / Pages**: Run `luna-editor init . --cloudflare` (adds `media-worker.mjs` for video byte-range seeking and `wrangler.jsonc`), then set `"publishCommand": "npx wrangler deploy"`.
- **GitHub Pages**: Publish `dist/` via GitHub Actions or set `"outDir": "docs"` and enable GitHub Pages from `/docs`.
- **Any static host / VPS / S3**: Upload `dist/` anywhere!

## Editor shortcuts

| Action | Shortcut |
| --- | --- |
| Find pages and layers | `Ctrl+K` (`⌘K`) |
| Save draft & rebuild | `Ctrl+S` (`⌘S`) |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Copy / Cut / Paste | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` |
| Duplicate layer | `Ctrl+D` |
| Move layer (1px / 10px) | `Arrow keys` / `Shift+Arrows` |
| Edit selected text | `Enter` or double-click |
| Preview / Exit preview | `Preview` button / `Esc` |
| Shortcuts list | `?` |

## Security

The editor server binds strictly to `127.0.0.1` (`localhost` only), enforces same-origin `Origin` + `X-Luna` headers on all writes, uses strong SHA-256 `ETag` / `If-Match` conflict detection so stale tabs cannot overwrite newer edits, validates uploaded file signatures, and renders only whitelisted rich-text formatting (never raw pasted HTML).

## License

MIT
