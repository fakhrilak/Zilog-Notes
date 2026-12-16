<div align="center">
  <img src="./src/assets/logo.png" alt="Zilog Notes Logo" width="96" height="96" />
  <h1>Zilog Notes</h1>
  <p>
    A fast, privacy-first macOS desktop notes app inspired by Apple Notes — built with <strong>Tauri v2</strong>, <strong>Rust</strong>, <strong>React</strong>, and <strong>Tiptap</strong>.<br />
    <em>Write once in Notes, sync &amp; publish seamlessly to your own WebDAV cloud.</em>
  </p>
</div>

---

## Screenshots

### Main Workspace (3-Column Apple Notes Layout)
![Zilog Notes Main Workspace](./img/image1.png)

### WebDAV & Sync Preferences
![Zilog Notes Preferences](./img/image-config.png)

---

## Key Features

- **Apple Notes Importer (Exact Order & Media)**:
  - Reads macOS `NoteStore.sqlite` (`ZICCLOUDSYNCINGOBJECT` / `ZICNOTEDATA`) and decodes Apple Notes gzip-compressed protobuf (`NoteStoreProto → Document → Note → AttributeRun`).
  - Preserves exact interleaving of paragraphs, monostyled code blocks, and inline images.
- **Lightweight On-Demand Media (`zilog-media://`)**:
  - Serves local Apple Notes attachments and authenticated WebDAV assets via a custom asynchronous Tauri URI protocol (`zilog-media://localhost/...`) instead of bloating Markdown/JSON with base64 binary text.
- **WebDAV Cloud Sync (`.zilog-notes`)**:
  - Syncs notes and `_assets` to your own WebDAV server inside a hidden root folder (`.zilog-notes`), with optional support for self-signed TLS certificates and offline local caching.
- **Rich Text & Developer-Friendly Editor (Tiptap v3)**:
  - Full Undo/Redo (`Cmd+Z` / `Cmd+Shift+Z`), headings, lists, task checklists, blockquotes, monostyled code blocks, resizable tables, and resizable/alignable images.
  - **Credential Alias Masking**: Automatically mask sensitive secrets/tokens in preview mode while keeping raw values intact.
  - **Typography Controls**: Customize font size, line height, paragraph spacing, and text/code colors.
- **Folder & Note Organization**:
  - Tag filtering (`#tag`), instant search, **Drag & Drop** notes between folders, and **Right-Click Context Menu** (`New Note`, `Duplicate Note`, `Move to ▸`, `Delete`).

---

## Tech Stack

- **Desktop & Backend**: [Tauri v2](https://v2.tauri.app/) (Rust), `rusqlite`, `flate2`, `reqwest`, `roxmltree`, `tokio`
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4
- **Editor**: [Tiptap v3](https://tiptap.dev/) (`StarterKit`, `Image`, `Table`, `TaskList`, `Link`, `Highlight`)
- **Icons**: `lucide-react`

---

## Getting Started

### Prerequisites
- **macOS** (for Apple Notes local import)
- **Node.js** `>= 18` & `npm`
- **Rust** (`rustup` / `cargo`)

### Install Dependencies
```bash
npm install
```

### Run in Development Mode
```bash
npm run tauri dev
```

### Build Production `.app` & `.dmg`
```bash
npm run tauri build
```
The compiled bundles will be generated at:
- `src-tauri/target/release/bundle/macos/Zilog Notes.app`
- `src-tauri/target/release/bundle/dmg/Zilog Notes_0.1.0_aarch64.dmg`

> **macOS Full Disk Access Permission**  
> To import notes and attachments from Apple Notes (`~/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite`), grant **Full Disk Access** to **Zilog Notes.app** (or your terminal when running `tauri dev`) in **System Settings → Privacy & Security → Full Disk Access**.

---

## Project Structure

```text
zilog-notes/
├── img/                        # README screenshots
├── public/                     # Public static assets
├── src/
│   ├── assets/logo.png         # App icon source
│   ├── components/
│   │   ├── Editor.tsx          # Tiptap rich-text editor & toolbar
│   │   ├── ResizableImage.tsx  # Custom resizable & alignable image node
│   │   └── TableControls.tsx   # Floating table row/column controls
│   ├── App.tsx                 # Main 3-column UI, DnD, context menu, WebDAV/Apple sync
│   ├── index.css               # Typography & theme variables
│   └── types.ts                # Shared TypeScript interfaces
└── src-tauri/
    ├── icons/                  # Generated Tauri app icons (.icns, .ico, .png)
    ├── src/
    │   ├── apple_notes.rs      # Apple Notes SQLite + protobuf parser & media resolver
    │   ├── lib.rs              # Tauri commands & zilog-media:// URI protocol handler
    │   └── webdav.rs           # Async WebDAV client
    ├── Cargo.toml
    └── tauri.conf.json
```
