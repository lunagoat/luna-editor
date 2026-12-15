# Luna Editor

A local, visual, drag-and-drop website editor for making your own weird personal website — shrines, wikis, portfolios, digital gardens, link pages, or whatever else you want to put on the internet.

Point it at **any directory**, design pages freely in your browser, and export clean, dependency-free static HTML/CSS/JS + media that you can host anywhere (GitHub Pages, Cloudflare Pages/Workers, Netlify, Neocities, Vercel, or any web server).

## Quick start

One command installs Luna Editor and asks a few questions to get your website going:

```sh
curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh
```

It starts by asking what you'd like to do:

```
What would you like to do?
  1) Make a website on a domain I just bought
  2) Put a website on a domain I already use  (replace an old site, or add a subdomain)
  3) Keep working on a website I made with Luna Editor
  4) Just try it out on this computer  (no domain needed yet)
```

Then it asks only what that choice needs (your domain, what the site is called, where its files go), and before putting anything online it shows the plan and waits for your yes. When it's done, the editor opens in your browser.

Run the questions again anytime with `luna-editor setup`, or just `luna-editor` from any folder that isn't a website. "Keep working on a website" lists the sites you've opened before.

### Updating

Run the same install command again (or `luna-editor update`) to get the newest Luna Editor:

- Only the editor program is replaced. Your websites, their pages and settings stay exactly as they are.
- Editors you have open switch to the new version by themselves, at the same address. The browser tab reloads once your changes are saved, so nothing you've typed gets lost.
- If anything goes wrong while downloading, the version you had keeps working.

### Going online

Sites are hosted on Cloudflare's free plan, with HTTPS included. When you pick a domain, setup takes care of:

1. **Cloudflare login**: opens your browser to log in, or sign up for a free account. Skipped if you're already logged in.
2. **Connecting the domain**:
   - Bought it from **Cloudflare**? It's already connected; nothing to do.
   - Bought it **somewhere else** (Namecheap, Porkbun, Squarespace, …)? It opens the Cloudflare dashboard so you can add the domain (**Onboard a domain** → Free plan). It then prints the two nameservers to paste into your registrar's settings and waits until Cloudflare sees the switch (usually minutes, rarely up to 24 hours).
3. **Build & deploy**: serves your site at the domain, plus its `www.` version. If the domain already shows something (an old site, or a registrar's "parked" page), setup asks whether to replace it or use a subdomain like `shrine.mycorner.net`.
4. **Opening the editor**: right away, without waiting on the domain. Cloudflare needs a minute or two to issue the HTTPS certificate for a new domain; the terminal says when your home page is live.

After that, the editor's **Publish ↗** button puts your changes online. You can stop at any point (say, while nameservers update) and run setup again later; finished steps are skipped. On a remote machine over SSH, run `npx wrangler@4 login --device` once first.

> Prefer no questions? These do the same steps directly:
> ```sh
> # install and set up a local site in one go
> curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh -s -- ~/my-weird-site
> # put a site online at a domain you own
> luna-editor online ~/my-weird-site --domain mycorner.net
> # or both at once
> curl -fsSL https://raw.githubusercontent.com/lunagoat/luna-editor/main/install.sh | sh -s -- ~/my-weird-site --domain mycorner.net --online
> ```
>
> Or clone this repo locally and run:
> ```sh
> git clone https://github.com/lunagoat/luna-editor.git
> cd luna-editor
> ./install.sh
> ```

Editing happens at **http://localhost:4397/editor**, with a preview of your site at **http://localhost:4397/**.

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
# Answer a few questions: new site, put one online, or reopen one
luna-editor setup

# Start the local editor & live preview for a website directory
luna-editor ~/my-weird-site

# Initialize a directory without starting the server
luna-editor init ~/my-weird-site --name "My Weird Site" --domain example.com

# Initialize with Cloudflare Workers video range-request support too
luna-editor init ~/my-weird-site --cloudflare

# Build static files to the output directory (default: dist/)
luna-editor build ~/my-weird-site

# Put the site online at a domain you own, without the questions (see "Going online")
luna-editor online ~/my-weird-site --domain mycorner.net

# Get the newest Luna Editor (see "Updating")
luna-editor update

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
- **Cloudflare Workers / Pages**: `luna-editor online --domain yourdomain.com` sets everything up for you (see [Going online](#going-online)). To do it by hand, run `luna-editor init . --cloudflare` (adds `media-worker.mjs` for video byte-range seeking and `wrangler.jsonc`), then set `"publishCommand": "npx wrangler deploy"`.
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
