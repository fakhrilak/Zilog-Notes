import React, { useState, useEffect, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Folder,
  Search,
  SquarePen,
  Trash2,
  RefreshCw,
  Cloud,
  Settings,
  CheckCircle2,
  AlertCircle,
  X,
  PanelLeft,
  CopyPlus,
  ShieldCheck,
  Type,
  Plus,
  Eye,
  EyeOff,
  ChevronRight,
  FolderInput,
  Share2,
  Copy,
  Clock,
} from "lucide-react";
import { NoteEditor } from "./components/Editor";
import {
  NoteItem,
  ImportedAppleNote,
  WebDavSettings,
  CredentialAlias,
  ReaderAppearance,
} from "./types";

const STORAGE_NOTES_KEY = "zilog_notes_local_cache_v1";
const STORAGE_WEBDAV_KEY = "zilog_notes_webdav_config_v1";

const DEFAULT_APPEARANCE: ReaderAppearance = {
  font_size: 14.5,
  line_height: 1.45,
  paragraph_spacing: 3,
  text_color: "#ebebf0",
  markdown_color: "#e4e4e7",
};

const DEFAULT_WEBDAV: WebDavSettings = {
  base_url: "https://zilog-cloud.zilog.zil/dav",
  public_url: "",
  username: "fakhril",
  password: "",
  root_folder: ".zilog-notes",
  allow_insecure: true,
  save_local: true,
  save_webdav: true,
  apple_notes_migrated: false,
  credential_aliases: [
    { id: "sample-alias-1", alias: "{{SERVER_IP_01}}", secret: "10.254.201.21" },
    { id: "alias-bankmandiri", alias: "zilog.zil", secret: "corp.bankmandiri.co.id" },
  ],
  appearance: DEFAULT_APPEARANCE,
};

const INITIAL_SAMPLE_NOTE: NoteItem = {
  id: "welcome-zilog-notes",
  title: "Backup & Restore MicroSD Raspberry Pi (macOS)",
  snippet: "1. Persiapan",
  folder: "Notes",
  account_type: "On My Mac",
  tags: ["raspi", "macos", "backup"],
  updated_at: new Date().toISOString(),
  webdav_path: ".zilog-notes/Notes/welcome-zilog-notes.md",
  content_html: `
    <p><strong>1. Persiapan</strong></p>
    <ul>
      <li>Matikan Raspberry Pi dengan aman: <code>sudo poweroff</code></li>
      <li>Cabut MicroSD, lalu colok ke Mac pakai card reader.</li>
      <li>Cek nomor disk eksternal (ganti diskX sesuai hasil, misal disk4):</li>
    </ul>
    <pre><code>diskutil list external</code></pre>
    <p><strong>2. Backup MicroSD ke Mac (.img.gz)</strong></p>
    <pre><code>sudo -v
diskutil unmountDisk /dev/diskX
sudo dd if=/dev/rdiskX bs=4m status=progress | gzip -1 &gt; ~/Downloads/rpi_backup.img.gz
diskutil eject /dev/diskX</code></pre>
  `,
};

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-screen w-screen bg-[#1C1C1E] text-red-300 p-8 font-mono text-xs overflow-auto">
          <h2 className="text-base font-bold text-red-400 mb-2">UI Runtime Error</h2>
          <pre className="whitespace-pre-wrap">{this.state.error.message}</pre>
          <pre className="whitespace-pre-wrap text-neutral-400 mt-2">
            {this.state.error.stack}
          </pre>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="mt-4 px-4 py-2 rounded-lg bg-[#FF4F5E] text-white font-sans cursor-pointer"
          >
            Recover UI
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function isCleanDisplayTag(tag: string): boolean {
  if (!tag || tag.length < 2 || tag.length > 32) return false;
  if (/^\d+$/.test(tag)) return false;
  if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(tag)) return false;
  return /[a-zA-Z]/.test(tag);
}

function formatNoteDate(isoString: string): string {
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return "Just now";
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  if (diffDays < 7) {
    return date.toLocaleDateString("en-US", { weekday: "long" });
  }
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
}

function formatFullHeaderDate(isoString: string): string {
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return "";
  return (
    date.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }) +
    " at " +
    date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  );
}

function maskSecretsForPreview(text: string, aliases: CredentialAlias[]): string {
  let out = text;
  const sorted = [...aliases]
    .filter((a) => a.secret.trim() && a.alias.trim())
    .sort((a, b) => b.secret.length - a.secret.length);
  for (const item of sorted) {
    out = out.split(item.secret.trim()).join(item.alias.trim());
  }
  return out;
}

export function App() {
  // Default 3-kolom seperti Apple Notes pada screenshot
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(true);
  const [isPreviewMasked, setIsPreviewMasked] = useState<boolean>(false);

  const [notes, setNotes] = useState<NoteItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_NOTES_KEY);
      const parsed = saved ? JSON.parse(saved) : null;
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : [INITIAL_SAMPLE_NOTE];
    } catch {
      return [INITIAL_SAMPLE_NOTE];
    }
  });

  const [selectedNoteId, setSelectedNoteId] = useState<string>(() => {
    const firstLocal = notes.find((n) => n && n.account_type !== "iCloud");
    return firstLocal?.id || notes[0]?.id || "";
  });
  const [selectedFolder, setSelectedFolder] = useState<string>("ALL");
  const [selectedAccountFilter, setSelectedAccountFilter] = useState<string>("LOCAL");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [webdavConfig, setWebdavConfig] = useState<WebDavSettings>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_WEBDAV_KEY);
      if (!saved) return DEFAULT_WEBDAV;
      const parsed = JSON.parse(saved);
      const rawRoot = typeof parsed.root_folder === "string" ? parsed.root_folder.trim().replace(/^\/+|\/+$/g, "") : "";
      const normRoot = !rawRoot || rawRoot === "zilog-notes" ? ".zilog-notes" : rawRoot.startsWith(".") ? rawRoot : `.${rawRoot}`;
      return {
        ...DEFAULT_WEBDAV,
        ...parsed,
        root_folder: normRoot,
        apple_notes_migrated: Boolean(parsed.apple_notes_migrated),
        credential_aliases: Array.isArray(parsed.credential_aliases)
          ? parsed.credential_aliases
          : DEFAULT_WEBDAV.credential_aliases,
        appearance: (() => {
          const savedApp = parsed.appearance || {};
          const mergedApp = { ...DEFAULT_APPEARANCE, ...savedApp };
          if (
            (mergedApp.line_height === 1.65 && mergedApp.paragraph_spacing === 8) ||
            (mergedApp.line_height === 1.75 && mergedApp.paragraph_spacing === 14)
          ) {
            mergedApp.line_height = DEFAULT_APPEARANCE.line_height;
            mergedApp.paragraph_spacing = DEFAULT_APPEARANCE.paragraph_spacing;
          }
          return mergedApp;
        })(),
      };
    } catch {
      return DEFAULT_WEBDAV;
    }
  });

  const [newSecretInput, setNewSecretInput] = useState<string>("");
  const [newAliasInput, setNewAliasInput] = useState<string>("");

  const [isWebDavConnected, setIsWebDavConnected] = useState<boolean>(false);
  const [isConnectingWebDav, setIsConnectingWebDav] = useState<boolean>(false);
  const [webdavModalError, setWebdavModalError] = useState<string | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [settingsTab, setSettingsTab] = useState<"storage" | "aliases" | "appearance">("storage");
  const [isSyncingApple, setIsSyncingApple] = useState<boolean>(false);
  const [isSavingWebDav, setIsSavingWebDav] = useState<boolean>(false);
  const [draggedNoteId, setDraggedNoteId] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{
    noteId: string;
    title: string;
    x: number;
    y: number;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    noteId: string;
    x: number;
    y: number;
  } | null>(null);
  const [showMoveSubmenu, setShowMoveSubmenu] = useState<boolean>(false);
  const [shareModalNote, setShareModalNote] = useState<NoteItem | null>(null);
  const [shareExpiration, setShareExpiration] = useState<string>("86400");
  const [shareUseMasked, setShareUseMasked] = useState<boolean>(true);
  const [isSharingBlog, setIsSharingBlog] = useState<boolean>(false);
  const [sharedUrlResult, setSharedUrlResult] = useState<{
    url: string;
    expires_at: string | null;
  } | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const dragStartRef = useRef<{
    noteId: string;
    title: string;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const saveTimeoutsRef = useRef<Map<string, number>>(new Map());
  const storageQuotaWarnedRef = useRef<boolean>(false);

  useEffect(() => {
    const app = webdavConfig.appearance || DEFAULT_APPEARANCE;
    const root = document.documentElement;
    root.style.setProperty("--editor-font-size", `${app.font_size}px`);
    root.style.setProperty("--editor-line-height", String(app.line_height));
    root.style.setProperty("--editor-paragraph-spacing", `${app.paragraph_spacing}px`);
    root.style.setProperty("--editor-text-color", app.text_color);
    root.style.setProperty("--editor-markdown-color", app.markdown_color);
  }, [webdavConfig.appearance]);

  useEffect(() => {
    const closeMenu = () => {
      setContextMenu(null);
      setShowMoveSubmenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      const ds = dragStartRef.current;
      if (!ds) return;
      const dx = e.clientX - ds.startX;
      const dy = e.clientY - ds.startY;
      if (!ds.active && Math.hypot(dx, dy) > 6) {
        ds.active = true;
        suppressClickRef.current = true;
        setDraggedNoteId(ds.noteId);
      }
      if (ds.active) {
        setDragGhost({ noteId: ds.noteId, title: ds.title, x: e.clientX, y: e.clientY });
        const els = document.elementsFromPoint(e.clientX, e.clientY);
        const dropEl = els.find((el) => el.hasAttribute("data-drop-folder"));
        const folder = dropEl?.getAttribute("data-drop-folder") || null;
        setDragOverFolder(folder);
      }
    };

    const onMouseUp = (e: MouseEvent) => {
      const ds = dragStartRef.current;
      if (!ds) return;
      if (ds.active) {
        const els = document.elementsFromPoint(e.clientX, e.clientY);
        const dropEl = els.find((el) => el.hasAttribute("data-drop-folder"));
        const targetFolder = dropEl?.getAttribute("data-drop-folder");
        if (targetFolder) {
          handleMoveNoteToFolder(ds.noteId, targetFolder);
        }
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 50);
      }
      dragStartRef.current = null;
      setDraggedNoteId(null);
      setDragOverFolder(null);
      setDragGhost(null);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webdavConfig.root_folder, webdavConfig.save_webdav, isWebDavConnected]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setIsSidebarOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (webdavConfig.save_local || !isWebDavConnected) {
      try {
        localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(notes));
        storageQuotaWarnedRef.current = false;
      } catch (e) {
        console.error("Failed caching notes:", e);
        if (!storageQuotaWarnedRef.current) {
          storageQuotaWarnedRef.current = true;
          showBanner(
            "error",
            "Local cache quota exceeded (likely large inline images). Connect WebDAV to store assets safely."
          );
        }
      }
    }
  }, [notes, webdavConfig.save_local, isWebDavConnected]);

  const buildWebdavNotePath = (rootFolder: string, folder: string, id: string, prefix = "") => {
    const cleanRoot = rootFolder.replace(/^\/+|\/+$/g, "");
    const cleanFolder = (folder || "Notes").trim().replace(/^\/+|\/+$/g, "").replace(/ /g, "-") || "Notes";
    return prefix ? `${cleanRoot}/${prefix}/${cleanFolder}/${id}.md` : `${cleanRoot}/${cleanFolder}/${id}.md`;
  };

  const showBanner = (type: "success" | "error", text: string) => {
    setStatusBanner({ type, text });
    setTimeout(() => setStatusBanner(null), 4000);
  };

  const deduplicateNotes = (items: NoteItem[]): NoteItem[] => {
    const seen = new Map<string, NoteItem>();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const cleanFolder = (item.folder || "Notes").replace(/^On-My-Mac\//i, "").toLowerCase();
      const normKey = `${cleanFolder}::${(item.title || "")
        .trim()
        .toLowerCase()}::${item.account_type === "iCloud" ? "icloud" : "local"}`;
      const existing = seen.get(normKey);
      if (!existing) {
        seen.set(normKey, item);
      }
    }
    return Array.from(seen.values());
  };

  const refreshLocalAppleNotes = async (
    silent = true,
    webdavReady = isWebDavConnected,
    preImported?: ImportedAppleNote[]
  ) => {
    setIsSyncingApple(true);
    try {
      const imported =
        preImported ??
        (await invoke<ImportedAppleNote[]>("load_apple_notes_on_startup", {
          syncOnMyMacToWebdav: webdavConfig.save_webdav && webdavReady,
        }));

      if (!Array.isArray(imported) || imported.length === 0) {
        if (!silent) {
          showBanner("error", "No Apple Notes found. Ensure Full Disk Access is enabled.");
        }
        return;
      }

      setNotes((prev) => {
        const safePrev = Array.isArray(prev) ? prev.filter((n) => n && typeof n === "object") : [];
        const existingMap = new Map(
          safePrev.map((n) => [
            `${n.account_type === "iCloud" ? "iCloud" : "Local"}::${(n.folder || "Notes").toLowerCase()}::${(
              n.title || ""
            )
              .trim()
              .toLowerCase()}`,
            n,
          ])
        );

        const importedMapped: NoteItem[] = [];
        for (const item of imported) {
          if (!item || typeof item !== "object") continue;
          const accType = item.account_type === "iCloud" ? "iCloud" : "On My Mac";
          const safeFolder =
            typeof item.folder === "string" && item.folder.trim() ? item.folder.trim() : "Notes";
          const safeTitle =
            typeof item.title === "string" && item.title.trim() ? item.title : "Untitled Note";
          const safeTags = Array.isArray(item.tags)
            ? item.tags.filter((t): t is string => typeof t === "string" && isCleanDisplayTag(t))
            : [];
          const safeBody = typeof item.body_html === "string" ? item.body_html : "<p></p>";
          const safeSnippet =
            typeof item.snippet === "string" && item.snippet.trim()
              ? item.snippet
              : safeBody.replace(/<[^>]+>/g, " ").slice(0, 90);

          const lookupKey = `${accType === "iCloud" ? "iCloud" : "Local"}::${safeFolder.toLowerCase()}::${safeTitle
            .trim()
            .toLowerCase()}`;
          const existing = existingMap.get(lookupKey);

          if (existing) {
            // Preserve existing (potentially edited) note content; never overwrite on re-import
            importedMapped.push(existing);
          } else {
            const id = crypto.randomUUID();
            importedMapped.push({
              id,
              title: safeTitle,
              snippet: safeSnippet || "No additional text",
              folder: safeFolder,
              account_type: accType,
              tags: safeTags,
              content_html: safeBody,
              updated_at: item.updated_at || new Date().toISOString(),
              webdav_path: buildWebdavNotePath(
                webdavConfig.root_folder,
                safeFolder,
                id,
                accType === "On My Mac" ? "On-My-Mac" : ""
              ),
              pending_webdav_sync:
                accType === "On My Mac" && webdavConfig.save_webdav && !webdavReady,
            });
          }
        }

        const combined = deduplicateNotes([
          ...safePrev.filter((n) => n.id !== "welcome-zilog-notes"),
          ...importedMapped,
        ]);
        return combined.length > 0 ? combined : safePrev;
      });

      setWebdavConfig((prevCfg) => {
        if (prevCfg.apple_notes_migrated) return prevCfg;
        const nextCfg = { ...prevCfg, apple_notes_migrated: true };
        localStorage.setItem(STORAGE_WEBDAV_KEY, JSON.stringify(nextCfg));
        return nextCfg;
      });

      if (!silent) {
        const localCount = imported.filter((i) => i && i.account_type !== "iCloud").length;
        showBanner("success", `Synced ${localCount} On My Mac notes.`);
      }
    } catch (err) {
      const msg = String(err);
      if (!silent || msg.includes("Full Disk Access") || msg.includes("Permission denied")) {
        showBanner("error", msg);
      }
    } finally {
      setIsSyncingApple(false);
    }
  };

  useEffect(() => {
    const initStartup = async () => {
      let connected = false;
      if (webdavConfig.base_url && webdavConfig.password && webdavConfig.save_webdav) {
        connected = await handleConnectWebDav(webdavConfig, true);
      }
      if (!webdavConfig.apple_notes_migrated) {
        await refreshLocalAppleNotes(true, connected);
      }
    };
    initStartup();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConnectWebDav = async (cfg: WebDavSettings, silent = false): Promise<boolean> => {
    const normalizedConfig: WebDavSettings = {
      ...cfg,
      base_url: cfg.base_url.trim(),
      username: cfg.username.trim(),
      root_folder: (() => {
        const raw = (cfg.root_folder || "").trim().replace(/^\/+|\/+$/g, "");
        if (!raw || raw === "zilog-notes") return ".zilog-notes";
        return raw.startsWith(".") ? raw : `.${raw}`;
      })(),
      save_local: cfg.save_local ?? true,
      save_webdav: cfg.save_webdav ?? true,
      apple_notes_migrated: cfg.apple_notes_migrated ?? false,
      credential_aliases: cfg.credential_aliases || [],
      appearance: cfg.appearance || DEFAULT_APPEARANCE,
    };

    setWebdavConfig(normalizedConfig);
    localStorage.setItem(STORAGE_WEBDAV_KEY, JSON.stringify(normalizedConfig));
    setWebdavModalError(null);

    try {
      await invoke("update_credential_aliases", {
        aliases: normalizedConfig.credential_aliases,
      });
    } catch (e) {
      console.error("Failed syncing aliases to backend:", e);
    }

    if (!normalizedConfig.save_webdav) {
      setIsWebDavConnected(false);
      if (!silent) {
        showBanner("success", "Settings saved (Local-only mode).");
        setIsSettingsOpen(false);
      }
      return false;
    }

    setIsConnectingWebDav(true);
    try {
      const resolvedPath = await invoke<string>("connect_webdav", { config: normalizedConfig });
      setIsWebDavConnected(true);

      const pendingLocal = notes.filter(
        (n) => n && n.pending_webdav_sync
      );
      const syncedPendingIds = new Set<string>();
      for (const pNote of pendingLocal) {
        try {
          await invoke("save_note_to_webdav", {
            note: { ...pNote, title: (pNote.title || "").trim() || "Untitled Note" },
          });
          syncedPendingIds.add(pNote.id);
        } catch (e) {
          console.error("Failed syncing pending note:", e);
        }
      }

      const remoteNotes = await invoke<NoteItem[]>("load_notes_from_webdav");
      setNotes((prev) => {
        const safePrev = Array.isArray(prev) ? prev.filter((n) => n && typeof n === "object") : [];
        const cleanedPrev = safePrev.map((n) =>
          !n.pending_webdav_sync || syncedPendingIds.has(n.id)
            ? { ...n, pending_webdav_sync: false }
            : n
        );
        const safeRemote = Array.isArray(remoteNotes)
          ? remoteNotes.filter((r) => r && typeof r === "object")
          : [];
        const formattedRemote = safeRemote.map((r) => ({
          ...r,
          folder:
            typeof r.folder === "string" && r.folder.trim()
              ? r.folder.replace(/^On-My-Mac\//, "")
              : "Notes",
          tags: Array.isArray(r.tags) ? r.tags.filter(isCleanDisplayTag) : [],
          account_type: "WebDAV" as const,
        }));
        const merged = deduplicateNotes([
          ...formattedRemote,
          ...cleanedPrev.filter((p) => p.id !== "welcome-zilog-notes"),
        ]);
        return merged.length > 0 ? merged : cleanedPrev;
      });

      if (!silent) {
        showBanner(
          "success",
          `Connected to ${resolvedPath} (${(remoteNotes || []).length} notes synced)`
        );
        setIsSettingsOpen(false);
      }
      return true;
    } catch (err) {
      setIsWebDavConnected(false);
      const errMsg = String(err);
      setWebdavModalError(errMsg);
      if (!silent) {
        showBanner("error", `WebDAV offline (${errMsg}). Notes remain safe locally.`);
      }
      return false;
    } finally {
      setIsConnectingWebDav(false);
    }
  };

  const handleSyncAppleNotes = async () => {
    setIsSyncingApple(true);
    try {
      const shouldUploadLocal = webdavConfig.save_webdav && isWebDavConnected;
      const imported = await invoke<ImportedAppleNote[]>("sync_from_apple_notes", {
        uploadLocalToWebdav: shouldUploadLocal,
      });

      if (!Array.isArray(imported) || imported.length === 0) {
        showBanner("error", "No Apple Notes found or Full Disk Access permission missing.");
        return;
      }

      await refreshLocalAppleNotes(false, isWebDavConnected, imported);
      setIsSettingsOpen(false);
    } catch (err) {
      showBanner("error", String(err));
    } finally {
      setIsSyncingApple(false);
    }
  };

  const handleAddCredentialAlias = () => {
    const secret = newSecretInput.trim();
    const alias = newAliasInput.trim();
    if (!secret || !alias) return;

    const updatedAliases: CredentialAlias[] = [
      ...webdavConfig.credential_aliases,
      { id: crypto.randomUUID(), secret, alias },
    ];
    const nextCfg = { ...webdavConfig, credential_aliases: updatedAliases };
    setWebdavConfig(nextCfg);
    localStorage.setItem(STORAGE_WEBDAV_KEY, JSON.stringify(nextCfg));
    invoke("update_credential_aliases", { aliases: updatedAliases }).catch(() => {});
    setNewSecretInput("");
    setNewAliasInput("");
  };

  const handleRemoveCredentialAlias = (id: string) => {
    const updatedAliases = webdavConfig.credential_aliases.filter((a) => a.id !== id);
    const nextCfg = { ...webdavConfig, credential_aliases: updatedAliases };
    setWebdavConfig(nextCfg);
    localStorage.setItem(STORAGE_WEBDAV_KEY, JSON.stringify(nextCfg));
    invoke("update_credential_aliases", { aliases: updatedAliases }).catch(() => {});
  };

  const updateAppearanceField = <K extends keyof ReaderAppearance>(
    key: K,
    value: ReaderAppearance[K]
  ) => {
    const nextCfg: WebDavSettings = {
      ...webdavConfig,
      appearance: {
        ...webdavConfig.appearance,
        [key]: value,
      },
    };
    setWebdavConfig(nextCfg);
    localStorage.setItem(STORAGE_WEBDAV_KEY, JSON.stringify(nextCfg));
  };

  const localNotesCount = useMemo(
    () => notes.filter((n) => n && n.account_type !== "iCloud").length,
    [notes]
  );

  const icloudNotesCount = useMemo(
    () => notes.filter((n) => n && n.account_type === "iCloud").length,
    [notes]
  );

  const folders = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const n of notes) {
      if (!n || typeof n !== "object") continue;
      if (selectedAccountFilter === "LOCAL" && n.account_type === "iCloud") continue;
      if (selectedAccountFilter === "ICLOUD" && n.account_type !== "iCloud") continue;
      const f = typeof n.folder === "string" && n.folder.trim() ? n.folder.trim() : "Notes";
      counts[f] = (counts[f] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
  }, [notes, selectedAccountFilter]);

  const allTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const n of notes) {
      if (!n || !Array.isArray(n.tags)) continue;
      for (const t of n.tags) {
        if (typeof t === "string" && isCleanDisplayTag(t.trim())) {
          tagSet.add(t.trim());
        }
      }
    }
    return Array.from(tagSet).sort((a, b) => a.localeCompare(b));
  }, [notes]);

  const filteredNotes = useMemo(() => {
    return notes
      .filter((n) => {
        if (!n || typeof n !== "object") return false;
        if (selectedAccountFilter !== "ALL") {
          if (selectedAccountFilter === "LOCAL" && n.account_type === "iCloud") return false;
          if (selectedAccountFilter === "ICLOUD" && n.account_type !== "iCloud") return false;
        }
        const folderName = typeof n.folder === "string" && n.folder.trim() ? n.folder.trim() : "Notes";
        if (selectedFolder !== "ALL" && folderName !== selectedFolder) return false;
        const noteTags = Array.isArray(n.tags) ? n.tags : [];
        if (selectedTag && !noteTags.includes(selectedTag)) return false;
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          return (
            String(n.title || "").toLowerCase().includes(q) ||
            String(n.snippet || "").toLowerCase().includes(q) ||
            String(n.content_html || "").toLowerCase().includes(q) ||
            noteTags.some((t) => String(t).toLowerCase().includes(q))
          );
        }
        return true;
      })
      .sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime());
  }, [notes, selectedAccountFilter, selectedFolder, selectedTag, searchQuery]);

  const groupedNotes = useMemo(() => {
    const now = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;

    const prev7: NoteItem[] = [];
    const prev30: NoteItem[] = [];
    const older: NoteItem[] = [];

    for (const n of filteredNotes) {
      const ts = new Date(n.updated_at || 0).getTime();
      const age = isNaN(ts) ? 0 : now - ts;
      if (age <= sevenDaysMs) prev7.push(n);
      else if (age <= thirtyDaysMs) prev30.push(n);
      else older.push(n);
    }

    return [
      { label: "Previous 7 Days", items: prev7 },
      { label: "Previous 30 Days", items: prev30 },
      { label: "Earlier", items: older },
    ].filter((g) => g.items.length > 0);
  }, [filteredNotes]);

  const activeNote = useMemo(
    () => notes.find((n) => n && n.id === selectedNoteId) || filteredNotes[0] || null,
    [notes, selectedNoteId, filteredNotes]
  );

  const handleCreateNote = async () => {
    const id = crypto.randomUUID();
    const folder = selectedFolder === "ALL" ? "Notes" : selectedFolder;
    const shouldSyncWebdav = webdavConfig.save_webdav;

    const newNote: NoteItem = {
      id,
      title: "",
      snippet: "No additional text",
      folder,
      account_type: shouldSyncWebdav ? "WebDAV" : "Local",
      tags: selectedTag ? [selectedTag] : [],
      content_html: "<p></p>",
      updated_at: new Date().toISOString(),
      webdav_path: buildWebdavNotePath(webdavConfig.root_folder, folder, id),
      pending_webdav_sync: shouldSyncWebdav && !isWebDavConnected,
    };

    setNotes((prev) => [newNote, ...prev]);
    setSelectedNoteId(id);
    if (selectedAccountFilter === "ICLOUD") {
      setSelectedAccountFilter("LOCAL");
    }

    if (shouldSyncWebdav && isWebDavConnected) {
      try {
        await invoke("save_note_to_webdav", {
          note: { ...newNote, title: "Untitled Note" },
        });
      } catch (err) {
        console.error("Initial WebDAV save failed:", err);
      }
    }
  };

  const handleMoveNoteToFolder = async (noteId: string, targetFolder: string) => {
    const cleanTarget = targetFolder.trim() || "Notes";
    let movedNote: NoteItem | null = null;
    let oldWebdavPath = "";

    setNotes((prev) =>
      prev.map((n) => {
        if (!n || n.id !== noteId) return n;
        if ((n.folder || "Notes") === cleanTarget) return n;
        oldWebdavPath = n.webdav_path || "";
        movedNote = {
          ...n,
          folder: cleanTarget,
          updated_at: new Date().toISOString(),
          webdav_path: buildWebdavNotePath(webdavConfig.root_folder, cleanTarget, n.id),
          pending_webdav_sync: webdavConfig.save_webdav && !isWebDavConnected,
        };
        return movedNote;
      })
    );

    if (!movedNote) return;
    showBanner("success", `Moved note to "${cleanTarget}"`);

    if (
      webdavConfig.save_webdav &&
      isWebDavConnected
    ) {
      try {
        if (oldWebdavPath) {
          await invoke("delete_note_from_webdav", { relPath: oldWebdavPath }).catch(() => {});
        }
        await invoke("save_note_to_webdav", { note: movedNote });
      } catch (e) {
        console.error("Failed moving note on WebDAV:", e);
      }
    }
  };

  const openShareModal = (note: NoteItem) => {
    setShareModalNote(note);
    setShareExpiration("86400");
    setShareUseMasked(true);
    setSharedUrlResult(null);
    setShareError(null);
  };

  const handlePublishShare = async () => {
    if (!shareModalNote) return;
    if (!webdavConfig.base_url.trim() || !webdavConfig.username.trim() || !webdavConfig.password) {
      setShareError("Please configure your Zilog Cloud URL, Username, and Password in Settings first.");
      return;
    }
    setIsSharingBlog(true);
    setShareError(null);
    try {
      const cleanPublic = (webdavConfig.public_url || "").trim().replace(/\/+$/, "");

      const titleToSend = shareUseMasked
        ? maskSecretsForPreview(shareModalNote.title, webdavConfig.credential_aliases)
        : shareModalNote.title;
      const htmlToSend = shareUseMasked
        ? maskSecretsForPreview(shareModalNote.content_html, webdavConfig.credential_aliases)
        : shareModalNote.content_html;
      const expiresInSeconds = shareExpiration === "never" ? null : Number(shareExpiration);

      const res = await invoke<{ id: string; url: string; expires_at: string | null }>(
        "share_note_to_blog",
        {
          baseUrl: webdavConfig.base_url,
          username: webdavConfig.username,
          password: webdavConfig.password,
          allowInsecure: webdavConfig.allow_insecure,
          title: titleToSend,
          folder: shareModalNote.folder || "Notes",
          tags: Array.isArray(shareModalNote.tags) ? shareModalNote.tags : [],
          contentHtml: htmlToSend,
          expiresInSeconds,
        }
      );
      const finalUrl = cleanPublic ? `${cleanPublic}/blog/${res.id}` : res.url;
      setSharedUrlResult({ url: finalUrl, expires_at: res.expires_at });
      showBanner("success", "Note published to Zilog Blog!");
    } catch (err) {
      setShareError(String(err));
    } finally {
      setIsSharingBlog(false);
    }
  };

  const handleDuplicateNote = async (sourceNote: NoteItem) => {
    const id = crypto.randomUUID();
    const shouldSyncWebdav = webdavConfig.save_webdav;
    const baseTitle = String(sourceNote.title || "").trim() || "Untitled Note";
    const copyTitle = `${baseTitle} (Copy)`;
    const targetFolder = sourceNote.folder || "Notes";

    const duplicated: NoteItem = {
      ...sourceNote,
      id,
      title: copyTitle,
      folder: targetFolder,
      account_type: shouldSyncWebdav ? "WebDAV" : "Local",
      updated_at: new Date().toISOString(),
      webdav_path: buildWebdavNotePath(webdavConfig.root_folder, targetFolder, id),
      pending_webdav_sync: shouldSyncWebdav && !isWebDavConnected,
    };

    setNotes((prev) => [duplicated, ...prev]);
    setSelectedNoteId(id);
    if (selectedAccountFilter === "ICLOUD") {
      setSelectedAccountFilter("LOCAL");
    }

    if (shouldSyncWebdav && isWebDavConnected) {
      try {
        await invoke("save_note_to_webdav", { note: duplicated });
        showBanner("success", `Duplicated "${baseTitle}" & synced to WebDAV`);
      } catch (err) {
        showBanner("error", `Duplicated locally, WebDAV sync failed: ${String(err)}`);
      }
    } else {
      showBanner("success", `Duplicated "${baseTitle}" locally`);
    }
  };

  const handleDeleteNote = async (id: string) => {
    const target = notes.find((n) => n && n.id === id);
    setNotes((prev) => {
      const next = prev.filter((n) => n && n.id !== id);
      if (selectedNoteId === id) {
        setSelectedNoteId(next[0]?.id || "");
      }
      return next;
    });

    if (isWebDavConnected && target?.webdav_path) {
      try {
        await invoke("delete_note_from_webdav", { relPath: target.webdav_path });
      } catch (err) {
        console.error("Failed deleting remote note:", err);
      }
    }
  };

  const handleUpdateNote = (id: string, title: string, contentHtml: string) => {
    if (isPreviewMasked) return;

    const plainText = String(contentHtml || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const tagMatches = Array.from(plainText.matchAll(/(?:^|\s)#([a-zA-Z0-9_-]+)/g))
      .map((m) => m[1])
      .filter(isCleanDisplayTag);
    const uniqueTags = Array.from(new Set(tagMatches));

    let updatedNoteObj: NoteItem | null = null;
    const isOfflinePending = webdavConfig.save_webdav && !isWebDavConnected;

    setNotes((prev) =>
      prev.map((n) => {
        if (!n || n.id !== id) return n;
        updatedNoteObj = {
          ...n,
          title,
          snippet: plainText.slice(0, 100) || "No additional text",
          tags: uniqueTags,
          content_html: contentHtml,
          updated_at: new Date().toISOString(),
          pending_webdav_sync: isOfflinePending,
        };
        return updatedNoteObj;
      })
    );

    if (
      webdavConfig.save_webdav &&
      isWebDavConnected &&
      updatedNoteObj
    ) {
      const existingTimeout = saveTimeoutsRef.current.get(id);
      if (existingTimeout) {
        window.clearTimeout(existingTimeout);
      }
      const noteToSync: NoteItem = {
        ...(updatedNoteObj as NoteItem),
        title: String((updatedNoteObj as NoteItem).title || "").trim() || "Untitled Note",
      };
      const timeoutId = window.setTimeout(async () => {
        saveTimeoutsRef.current.delete(id);
        setIsSavingWebDav(true);
        try {
          await invoke("save_note_to_webdav", { note: noteToSync });
        } catch (err) {
          console.error("Auto-save WebDAV failed:", err);
        } finally {
          setIsSavingWebDav(false);
        }
      }, 1000);
      saveTimeoutsRef.current.set(id, timeoutId);
    }
  };

  const handleUploadImage = async (file: File): Promise<string> => {
    const arrayBuffer = await file.arrayBuffer();
    const bytes = Array.from(new Uint8Array(arrayBuffer));

    if (webdavConfig.save_webdav && isWebDavConnected) {
      try {
        const relPath = await invoke<string>("upload_note_asset", {
          fileName: file.name,
          bytes,
        });
        return `zilog-media://localhost/webdav/${encodeURIComponent(relPath)}`;
      } catch (err) {
        showBanner("error", `Image upload failed, using inline fallback: ${String(err)}`);
      }
    }

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    });
  };

  const displayedTitle = activeNote
    ? isPreviewMasked
      ? maskSecretsForPreview(activeNote.title, webdavConfig.credential_aliases)
      : activeNote.title
    : "";

  const displayedContent = activeNote
    ? isPreviewMasked
      ? maskSecretsForPreview(activeNote.content_html, webdavConfig.credential_aliases)
      : activeNote.content_html
    : "";

  return (
    <AppErrorBoundary>
      <div className="flex h-screen w-screen overflow-hidden bg-[#1C1C1E] text-[#EBEBF0] select-none font-sans">
        {/* COLUMN 1: APPLE NOTES SIDEBAR (#262628) */}
        {isSidebarOpen && (
          <aside className="w-56 flex-shrink-0 bg-[#262628] border-r border-[#2C2C2E] flex flex-col justify-between">
            <div className="flex flex-col flex-1 min-h-0">
              {/* Traffic lights spacer + Sidebar Toggle */}
              <div
                data-tauri-drag-region
                className="flex items-center justify-end px-3 pt-3 pb-2 h-11"
              >
                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(false)}
                  title="Hide Sidebar (Cmd+\)"
                  className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-300 cursor-pointer"
                >
                  <PanelLeft className="w-4 h-4" />
                </button>
              </div>

              <div className="px-2.5 overflow-y-auto flex-1 space-y-4">
                {/* On My Mac Section */}
                <div>
                  <div className="px-2 mb-1 text-[11px] font-semibold text-[#8E8E93]">
                    On My Mac
                  </div>
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAccountFilter("LOCAL");
                        setSelectedFolder("ALL");
                        setSelectedTag(null);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
                        selectedAccountFilter === "LOCAL" &&
                        selectedFolder === "ALL" &&
                        !selectedTag
                          ? "bg-[#FF4F5E] text-white font-medium"
                          : "text-[#EBEBF0] hover:bg-white/[0.06]"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Folder
                          className={`w-4 h-4 flex-shrink-0 ${
                            selectedAccountFilter === "LOCAL" &&
                            selectedFolder === "ALL" &&
                            !selectedTag
                              ? "text-white"
                              : "text-[#FF4F5E]"
                          }`}
                        />
                        <span className="truncate">All On My Mac</span>
                      </span>
                      <span
                        className={`text-xs ${
                          selectedAccountFilter === "LOCAL" &&
                          selectedFolder === "ALL" &&
                          !selectedTag
                            ? "text-white/90"
                            : "text-[#8E8E93]"
                        }`}
                      >
                        {localNotesCount}
                      </span>
                    </button>

                    {folders.map(([folderName, count]) => {
                      const isSelected =
                        selectedAccountFilter === "LOCAL" && selectedFolder === folderName;
                      const isDragOver = dragOverFolder === folderName;
                      return (
                        <button
                          key={folderName}
                          type="button"
                          data-drop-folder={folderName}
                          onClick={() => {
                            setSelectedAccountFilter("LOCAL");
                            setSelectedFolder(folderName);
                            setSelectedTag(null);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = "move";
                            if (dragOverFolder !== folderName) {
                              setDragOverFolder(folderName);
                            }
                          }}
                          onDragLeave={() => {
                            setDragOverFolder((prev) => (prev === folderName ? null : prev));
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const noteId = e.dataTransfer.getData("text/plain") || draggedNoteId;
                            setDraggedNoteId(null);
                            setDragOverFolder(null);
                            if (noteId) {
                              handleMoveNoteToFolder(noteId, folderName);
                            }
                          }}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
                            isDragOver
                              ? "bg-[#FF4F5E]/25 ring-1 ring-[#FF4F5E] text-white font-medium"
                              : isSelected
                              ? "bg-[#FF4F5E] text-white font-medium"
                              : "text-[#EBEBF0] hover:bg-white/[0.06]"
                          }`}
                        >
                          <span className="flex items-center gap-2 truncate">
                            <Folder
                              className={`w-4 h-4 flex-shrink-0 ${
                                isSelected ? "text-white" : "text-[#FF4F5E]"
                              }`}
                            />
                            <span className="truncate">{folderName}</span>
                          </span>
                          <span
                            className={`text-xs ${
                              isSelected ? "text-white/90" : "text-[#8E8E93]"
                            }`}
                          >
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* iCloud Section */}
                {icloudNotesCount > 0 && (
                  <div>
                    <div className="px-2 mb-1 text-[11px] font-semibold text-[#8E8E93]">
                      iCloud
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAccountFilter("ICLOUD");
                        setSelectedFolder("ALL");
                        setSelectedTag(null);
                      }}
                      className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${
                        selectedAccountFilter === "ICLOUD"
                          ? "bg-[#FF4F5E] text-white font-medium"
                          : "text-[#EBEBF0] hover:bg-white/[0.06]"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Folder
                          className={`w-4 h-4 flex-shrink-0 ${
                            selectedAccountFilter === "ICLOUD" ? "text-white" : "text-[#FF4F5E]"
                          }`}
                        />
                        <span className="truncate">Notes</span>
                      </span>
                      <span
                        className={`text-xs ${
                          selectedAccountFilter === "ICLOUD" ? "text-white/90" : "text-[#8E8E93]"
                        }`}
                      >
                        {icloudNotesCount}
                      </span>
                    </button>
                  </div>
                )}

                {/* Apple Notes Pill Tags */}
                <div>
                  <div className="px-2 mb-1.5 text-[11px] font-semibold text-[#8E8E93]">
                    Tags
                  </div>
                  <div className="flex flex-wrap gap-1.5 px-1 max-h-48 overflow-y-auto">
                    <button
                      type="button"
                      onClick={() => setSelectedTag(null)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        selectedTag === null
                          ? "bg-[#48484A] text-white"
                          : "bg-[#323235] text-neutral-300 hover:bg-[#3E3E42]"
                      }`}
                    >
                      All Tags
                    </button>
                    {allTags.map((tag) => {
                      const active = selectedTag === tag;
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setSelectedTag(active ? null : tag)}
                          className={`px-2 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? "bg-[#FF4F5E] text-white"
                              : "bg-[#323235] text-neutral-200 hover:bg-[#3E3E42]"
                          }`}
                        >
                          #{tag}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Bottom WebDAV & Settings Trigger */}
            <div className="p-2.5 border-t border-[#2C2C2E] flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setSettingsTab("storage");
                  setWebdavModalError(null);
                  setIsSettingsOpen(true);
                }}
                className="flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-white/[0.06] text-[11px] text-[#8E8E93] hover:text-white transition-colors cursor-pointer"
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isWebDavConnected ? "bg-emerald-400" : "bg-neutral-500"
                  }`}
                />
                <span>{isWebDavConnected ? "WebDAV Synced" : "Local Mode"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSettingsTab("storage");
                  setWebdavModalError(null);
                  setIsSettingsOpen(true);
                }}
                title="Settings & Aliases"
                className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-400 hover:text-white cursor-pointer"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>
          </aside>
        )}

        {/* COLUMN 2: NOTES LIST (#1E1E20) */}
        <section className="w-72 flex-shrink-0 bg-[#1E1E20] border-r border-[#2C2C2E] flex flex-col">
          {/* Header */}
          <div
            data-tauri-drag-region
            className={`px-4 pt-3 pb-2.5 border-b border-[#2C2C2E] flex items-center justify-between ${
              !isSidebarOpen ? "pl-20" : ""
            }`}
          >
            <div className="flex items-center gap-2">
              {!isSidebarOpen && (
                <button
                  type="button"
                  onClick={() => setIsSidebarOpen(true)}
                  title="Show Sidebar (Cmd+\)"
                  className="p-1 rounded-md hover:bg-white/[0.08] text-neutral-300 cursor-pointer"
                >
                  <PanelLeft className="w-4 h-4" />
                </button>
              )}
              <div>
                <h2 className="text-[15px] font-bold text-white leading-tight">
                  {selectedTag
                    ? `#${selectedTag}`
                    : selectedFolder !== "ALL"
                    ? selectedFolder
                    : "Notes"}
                </h2>
                <p className="text-[11px] text-[#8E8E93]">{filteredNotes.length} notes</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => refreshLocalAppleNotes(false, isWebDavConnected)}
              disabled={isSyncingApple}
              title="Sync Apple Notes"
              className="p-1.5 rounded-full hover:bg-white/[0.08] text-neutral-400 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingApple ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* Note List Items */}
          <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-4">
            {groupedNotes.map((group) => (
              <div key={group.label}>
                <div className="px-2 mb-1.5 text-[11px] font-bold text-[#8E8E93]">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.items.map((note) => {
                    const isActive = activeNote?.id === note.id;
                    const displayTitle = String(note.title || "").trim() || "New Note";
                    return (
                      <div
                        key={note.id}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          if ((e.target as HTMLElement).closest("button")) return;
                          dragStartRef.current = {
                            noteId: note.id,
                            title: displayTitle,
                            startX: e.clientX,
                            startY: e.clientY,
                            active: false,
                          };
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSelectedNoteId(note.id);
                          setShowMoveSubmenu(false);
                          const x = Math.min(e.clientX, window.innerWidth - 240);
                          const y = Math.min(e.clientY, window.innerHeight - 260);
                          setContextMenu({ noteId: note.id, x, y });
                        }}
                        onClick={() => {
                          if (suppressClickRef.current) return;
                          setSelectedNoteId(note.id);
                        }}
                        className={`group relative px-3.5 py-2.5 rounded-lg cursor-pointer transition-colors select-none ${
                          draggedNoteId === note.id ? "opacity-40" : ""
                        } ${
                          isActive
                            ? "bg-[#3A3A3D] text-white"
                            : "hover:bg-white/[0.04] text-[#EBEBF0] border-b border-[#2C2C2E]/60"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-[13.5px] font-bold truncate leading-snug">
                            {displayTitle}
                          </h3>
                          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDuplicateNote(note);
                              }}
                              title="Duplicate Note"
                              className="p-0.5 rounded text-neutral-400 hover:text-white cursor-pointer"
                            >
                              <CopyPlus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteNote(note.id);
                              }}
                              title="Delete Note"
                              className="p-0.5 rounded text-neutral-400 hover:text-[#FF4F5E] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 mt-0.5 text-[12px]">
                          <span className="text-[#EBEBF0]/90 font-normal flex-shrink-0">
                            {formatNoteDate(note.updated_at)}
                          </span>
                          <span className="truncate text-[#8E8E93]">{note.snippet}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}

            {filteredNotes.length === 0 && (
              <div className="text-center text-xs text-[#8E8E93] py-12">No notes found.</div>
            )}
          </div>
        </section>

        {/* COLUMN 3: APPLE NOTES EDITOR (#1C1C1E) */}
        <main className="flex-1 flex flex-col bg-[#1C1C1E] min-w-0 relative">
          {statusBanner && (
            <div
              className={`absolute top-12 right-6 z-50 flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium shadow-xl border ${
                statusBanner.type === "success"
                  ? "bg-[#2C2C2E] border-emerald-500/40 text-emerald-300"
                  : "bg-[#2C2C2E] border-[#FF4F5E]/40 text-red-300"
              }`}
            >
              {statusBanner.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ) : (
                <AlertCircle className="w-4 h-4 text-[#FF4F5E]" />
              )}
              <span>{statusBanner.text}</span>
            </div>
          )}

          {/* Top Bar */}
          <div
            data-tauri-drag-region
            className="flex items-center justify-between px-4 py-2 border-b border-[#2C2C2E] h-11"
          >
            <div className="flex items-center gap-1.5 z-10">
              <button
                type="button"
                onClick={handleCreateNote}
                title="New Note"
                className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-300 hover:text-white cursor-pointer"
              >
                <SquarePen className="w-4 h-4" />
              </button>

              {activeNote && (
                <button
                  type="button"
                  onClick={() => handleDuplicateNote(activeNote)}
                  title="Duplicate Note"
                  className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-300 hover:text-white cursor-pointer"
                >
                  <CopyPlus className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setSettingsTab("appearance");
                  setIsSettingsOpen(true);
                }}
                title="Typography & Colors"
                className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-300 hover:text-white cursor-pointer"
              >
                <Type className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setSettingsTab("aliases");
                  setIsSettingsOpen(true);
                }}
                title="Credential Aliases"
                className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-300 hover:text-white cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
              </button>
            </div>

            {/* Right Search & Publish Preview */}
            <div className="flex items-center gap-2 z-10">
              {activeNote && (
                <button
                  type="button"
                  onClick={() => openShareModal(activeNote)}
                  title="Share Note to Zilog Blog"
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-[#FF4F5E]/15 text-[#FF4F5E] hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Share</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsPreviewMasked((v) => !v)}
                title="Toggle Alias Publish Preview"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  isPreviewMasked
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "hover:bg-white/[0.08] text-neutral-400 hover:text-neutral-200"
                }`}
              >
                {isPreviewMasked ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Aliased</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" />
                    <span>Raw</span>
                  </>
                )}
              </button>

              <div className="relative w-44">
                <Search className="w-3.5 h-3.5 text-[#8E8E93] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="Search"
                  className="w-full bg-[#2C2C2E] text-xs text-neutral-100 placeholder-[#8E8E93] pl-8 pr-2.5 py-1 rounded-md border border-white/[0.06] focus:outline-none focus:border-[#FF4F5E]"
                />
              </div>
            </div>
          </div>

          {activeNote ? (
            <div className="flex flex-col flex-1 min-h-0">
              {/* Centered Apple Notes Timestamp */}
              <div className="text-center pt-2.5 pb-1 text-[11px] text-[#8E8E93]">
                {formatFullHeaderDate(activeNote.updated_at)}
                {isSavingWebDav ? " • Syncing..." : ""}
              </div>

              {/* Note Title */}
              <div className="px-8 pt-1 pb-1">
                <input
                  type="text"
                  value={displayedTitle}
                  readOnly={isPreviewMasked}
                  onChange={(e) =>
                    handleUpdateNote(activeNote.id, e.target.value, activeNote.content_html)
                  }
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="Title"
                  className="w-full bg-transparent text-[22px] font-bold text-white placeholder-neutral-600 focus:outline-none select-text"
                />
              </div>

              {/* Editor */}
              <div className="flex-1 min-h-0">
                <NoteEditor
                  key={`${activeNote.id}-${isPreviewMasked ? "masked" : "raw"}`}
                  title={displayedTitle}
                  content={displayedContent}
                  aliases={webdavConfig.credential_aliases}
                  onChange={(html) => handleUpdateNote(activeNote.id, activeNote.title, html)}
                  onUploadImage={handleUploadImage}
                />
              </div>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[#8E8E93] text-sm">
              Select or create a note
            </div>
          )}
        </main>

        {/* MODAL: SETTINGS (STORAGE | CREDENTIAL ALIASES | APPEARANCE) */}
        {isSettingsOpen && (
          <div
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setIsSettingsOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg bg-[#262628] border border-white/10 rounded-2xl p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-[15px] font-semibold text-white flex items-center gap-2">
                  <Settings className="w-4 h-4 text-[#FF4F5E]" />
                  Zilog Notes Preferences
                </h3>
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(false)}
                  className="p-1 rounded-lg hover:bg-white/10 text-neutral-400 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Tabs */}
              <div className="flex items-center gap-1 p-1 mb-5 rounded-xl bg-[#1C1C1E] border border-white/[0.06] text-xs">
                <button
                  type="button"
                  onClick={() => setSettingsTab("storage")}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                    settingsTab === "storage"
                      ? "bg-[#3A3A3D] text-white"
                      : "text-neutral-400 hover:text-white"
                  }`}
                >
                  <Cloud className="w-3.5 h-3.5 text-[#FF4F5E]" />
                  WebDAV & Sync
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsTab("aliases")}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                    settingsTab === "aliases"
                      ? "bg-[#3A3A3D] text-white"
                      : "text-neutral-400 hover:text-white"
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Aliases ({webdavConfig.credential_aliases.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsTab("appearance")}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
                    settingsTab === "appearance"
                      ? "bg-[#3A3A3D] text-white"
                      : "text-neutral-400 hover:text-white"
                  }`}
                >
                  <Type className="w-3.5 h-3.5 text-sky-400" />
                  Typography
                </button>
              </div>

              {/* TAB 1: STORAGE & WEBDAV */}
              {settingsTab === "storage" && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleConnectWebDav(webdavConfig);
                  }}
                  className="space-y-4 text-xs"
                >
                  {webdavModalError && (
                    <div className="p-3 rounded-xl bg-red-950/80 border border-red-500/30 text-red-200 text-xs break-words">
                      {webdavModalError}
                    </div>
                  )}

                  <div className="p-3 rounded-xl bg-[#1C1C1E] border border-white/[0.07] space-y-2">
                    <div className="font-semibold text-neutral-200">Default Save Target</div>
                    <div className="flex items-center gap-6 pt-1">
                      <label className="flex items-center gap-2 text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={webdavConfig.save_local}
                          onChange={(e) => {
                            const nextLocal = e.target.checked;
                            setWebdavConfig({
                              ...webdavConfig,
                              save_local: nextLocal || !webdavConfig.save_webdav,
                            });
                          }}
                          className="accent-[#FF4F5E] w-3.5 h-3.5"
                        />
                        Save Local
                      </label>

                      <label className="flex items-center gap-2 text-neutral-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={webdavConfig.save_webdav}
                          onChange={(e) => {
                            const nextWebdav = e.target.checked;
                            setWebdavConfig({
                              ...webdavConfig,
                              save_webdav: nextWebdav,
                              save_local: !nextWebdav ? true : webdavConfig.save_local,
                            });
                          }}
                          className="accent-[#FF4F5E] w-3.5 h-3.5"
                        />
                        Save WebDAV
                      </label>
                    </div>
                  </div>

                  <div>
                    <label className="block text-neutral-400 mb-1">WebDAV URL (Internal)</label>
                    <input
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={webdavConfig.base_url}
                      onChange={(e) =>
                        setWebdavConfig({ ...webdavConfig, base_url: e.target.value })
                      }
                      className="w-full bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-neutral-100 focus:outline-none focus:border-[#FF4F5E] select-text"
                    />
                  </div>

                  <div>
                    <label className="block text-neutral-400 mb-1">
                      Public / Cloudflare URL (optional, for Share links)
                    </label>
                    <input
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={webdavConfig.public_url || ""}
                      onChange={(e) =>
                        setWebdavConfig({ ...webdavConfig, public_url: e.target.value })
                      }
                      placeholder="https://cloud.yourdomain.com"
                      className="w-full bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-neutral-100 focus:outline-none focus:border-[#FF4F5E] select-text"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-neutral-400 mb-1">Username</label>
                      <input
                        type="text"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={webdavConfig.username}
                        onChange={(e) =>
                          setWebdavConfig({ ...webdavConfig, username: e.target.value })
                        }
                        className="w-full bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-neutral-100 focus:outline-none focus:border-[#FF4F5E] select-text"
                      />
                    </div>
                    <div>
                      <label className="block text-neutral-400 mb-1">Password</label>
                      <input
                        type="password"
                        autoCapitalize="none"
                        autoCorrect="off"
                        value={webdavConfig.password}
                        onChange={(e) =>
                          setWebdavConfig({ ...webdavConfig, password: e.target.value })
                        }
                        className="w-full bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-neutral-100 focus:outline-none focus:border-[#FF4F5E] select-text"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-neutral-400 mb-1">
                      Hidden Root Folder (at WebDAV root)
                    </label>
                    <input
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={webdavConfig.root_folder}
                      onChange={(e) =>
                        setWebdavConfig({ ...webdavConfig, root_folder: e.target.value })
                      }
                      className="w-full bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-neutral-100 focus:outline-none focus:border-[#FF4F5E] select-text"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={webdavConfig.allow_insecure}
                      onChange={(e) =>
                        setWebdavConfig({ ...webdavConfig, allow_insecure: e.target.checked })
                      }
                      className="accent-[#FF4F5E]"
                    />
                    Allow self-signed TLS certificate
                  </label>

                  <div className="pt-3 border-t border-white/10 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-neutral-200 font-medium flex items-center gap-2">
                          Apple Notes Migration
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded ${
                              webdavConfig.apple_notes_migrated
                                ? "bg-emerald-500/15 text-emerald-400"
                                : "bg-amber-500/15 text-amber-400"
                            }`}
                          >
                            {webdavConfig.apple_notes_migrated ? "Migrated" : "Pending"}
                          </span>
                        </div>
                        <div className="text-[11px] text-neutral-500">
                          One-time import on first launch; manual import adds missing notes only
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleSyncAppleNotes}
                        disabled={isSyncingApple}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#3A3A3D] hover:bg-[#48484C] text-white text-xs font-medium cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isSyncingApple ? "animate-spin" : ""}`}
                        />
                        {isSyncingApple ? "Syncing..." : "Re-Import"}
                      </button>
                    </div>
                    <label className="flex items-center gap-2 text-neutral-400 cursor-pointer text-[11px]">
                      <input
                        type="checkbox"
                        checked={webdavConfig.apple_notes_migrated}
                        onChange={(e) =>
                          setWebdavConfig({
                            ...webdavConfig,
                            apple_notes_migrated: e.target.checked,
                          })
                        }
                        className="accent-[#FF4F5E]"
                      />
                      Skip automatic Apple Notes import on startup (already migrated)
                    </label>
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setIsSettingsOpen(false)}
                      className="px-4 py-2 rounded-lg text-xs text-neutral-400 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isConnectingWebDav}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#FF4F5E] hover:bg-[#ff3b4c] text-white cursor-pointer disabled:opacity-50"
                    >
                      {isConnectingWebDav ? "Saving..." : "Save & Connect"}
                    </button>
                  </div>
                </form>
              )}

              {/* TAB 2: CREDENTIAL ALIASES */}
              {settingsTab === "aliases" && (
                <div className="space-y-4 text-xs">
                  <p className="text-[11px] text-neutral-400 leading-relaxed">
                    Text matching a <span className="text-white font-medium">Secret</span> is
                    highlighted with a dashed green underline in your note (hover to inspect the
                    original value) and automatically replaced with its{" "}
                    <span className="text-emerald-400 font-medium">Alias</span> when synced to
                    WebDAV.
                  </p>

                  <div className="grid grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={newSecretInput}
                      onChange={(e) => setNewSecretInput(e.target.value)}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="Original (e.g. 10.254.201.21)"
                      className="col-span-6 bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-neutral-100 focus:outline-none focus:border-[#FF4F5E] select-text font-mono text-[11px]"
                    />
                    <input
                      type="text"
                      value={newAliasInput}
                      onChange={(e) => setNewAliasInput(e.target.value)}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder="Alias (e.g. {{NODE_IP_1}})"
                      className="col-span-4 bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-emerald-300 focus:outline-none focus:border-[#FF4F5E] select-text font-mono text-[11px]"
                    />
                    <button
                      type="button"
                      onClick={handleAddCredentialAlias}
                      className="col-span-2 flex items-center justify-center gap-1 rounded-lg bg-[#FF4F5E] hover:bg-[#ff3b4c] text-white font-semibold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add
                    </button>
                  </div>

                  <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                    {webdavConfig.credential_aliases.length === 0 ? (
                      <div className="text-center text-neutral-500 py-8">
                        No credential aliases configured.
                      </div>
                    ) : (
                      webdavConfig.credential_aliases.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#1C1C1E] border border-white/[0.06] font-mono text-[11px]"
                        >
                          <div className="flex items-center gap-2 truncate">
                            <span className="text-neutral-200 truncate max-w-[170px]">
                              {item.secret}
                            </span>
                            <span className="text-neutral-500">→</span>
                            <span className="text-emerald-400 font-semibold">{item.alias}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveCredentialAlias(item.id)}
                            className="p-1 text-neutral-500 hover:text-[#FF4F5E] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={() => setIsSettingsOpen(false)}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#3A3A3D] hover:bg-[#48484C] text-white cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 3: TYPOGRAPHY & COLORS */}
              {settingsTab === "appearance" && (
                <div className="space-y-4 text-xs">
                  <div className="p-3 rounded-xl bg-[#1C1C1E] border border-white/[0.06]">
                    <div className="flex justify-between mb-1.5">
                      <span className="text-neutral-300 font-medium">Content Font Size</span>
                      <span className="text-[#FF4F5E] font-mono font-semibold">
                        {webdavConfig.appearance.font_size}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={13}
                      max={22}
                      step={0.5}
                      value={webdavConfig.appearance.font_size}
                      onChange={(e) =>
                        updateAppearanceField("font_size", Number(e.target.value))
                      }
                      className="w-full accent-[#FF4F5E] cursor-pointer"
                    />
                  </div>

                  <div className="p-3 rounded-xl bg-[#1C1C1E] border border-white/[0.06]">
                    <div className="flex justify-between mb-1.5">
                      <span className="text-neutral-300 font-medium">Line Spacing</span>
                      <span className="text-[#FF4F5E] font-mono font-semibold">
                        {webdavConfig.appearance.line_height.toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={1.3}
                      max={2.2}
                      step={0.05}
                      value={webdavConfig.appearance.line_height}
                      onChange={(e) =>
                        updateAppearanceField("line_height", Number(e.target.value))
                      }
                      className="w-full accent-[#FF4F5E] cursor-pointer"
                    />
                  </div>

                  <div className="p-3 rounded-xl bg-[#1C1C1E] border border-white/[0.06]">
                    <div className="flex justify-between mb-1.5">
                      <span className="text-neutral-300 font-medium">
                        Paragraph Top & Bottom Spacing
                      </span>
                      <span className="text-[#FF4F5E] font-mono font-semibold">
                        {webdavConfig.appearance.paragraph_spacing}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={4}
                      max={24}
                      step={2}
                      value={webdavConfig.appearance.paragraph_spacing}
                      onChange={(e) =>
                        updateAppearanceField("paragraph_spacing", Number(e.target.value))
                      }
                      className="w-full accent-[#FF4F5E] cursor-pointer"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 rounded-xl bg-[#1C1C1E] border border-white/[0.06] space-y-2">
                      <div className="text-neutral-300 font-medium">Content Color</div>
                      <div className="flex items-center gap-2">
                        {["#ebebf0", "#ffffff", "#d6d3d1", "#cbd5e1"].map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => updateAppearanceField("text_color", c)}
                            style={{ backgroundColor: c }}
                            className={`w-5 h-5 rounded-full border cursor-pointer ${
                              webdavConfig.appearance.text_color === c
                                ? "ring-2 ring-[#FF4F5E] border-white"
                                : "border-white/20"
                            }`}
                          />
                        ))}
                        <input
                          type="color"
                          value={webdavConfig.appearance.text_color}
                          onChange={(e) => updateAppearanceField("text_color", e.target.value)}
                          className="w-6 h-6 bg-transparent border-0 cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="p-3 rounded-xl bg-[#1C1C1E] border border-white/[0.06] space-y-2">
                      <div className="text-neutral-300 font-medium">Monostyled / Code Color</div>
                      <div className="flex items-center gap-2">
                        {["#e4e4e7", "#38bdf8", "#34d399", "#fbbf24"].map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => updateAppearanceField("markdown_color", c)}
                            style={{ backgroundColor: c }}
                            className={`w-5 h-5 rounded-full border cursor-pointer ${
                              webdavConfig.appearance.markdown_color === c
                                ? "ring-2 ring-[#FF4F5E] border-white"
                                : "border-white/20"
                            }`}
                          />
                        ))}
                        <input
                          type="color"
                          value={webdavConfig.appearance.markdown_color}
                          onChange={(e) =>
                            updateAppearanceField("markdown_color", e.target.value)
                          }
                          className="w-6 h-6 bg-transparent border-0 cursor-pointer"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        const nextCfg = { ...webdavConfig, appearance: DEFAULT_APPEARANCE };
                        setWebdavConfig(nextCfg);
                        localStorage.setItem(STORAGE_WEBDAV_KEY, JSON.stringify(nextCfg));
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs text-neutral-400 hover:text-white cursor-pointer"
                    >
                      Reset Defaults
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsSettingsOpen(false)}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#3A3A3D] hover:bg-[#48484C] text-white cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
        {/* POINTER DRAG GHOST */}
        {dragGhost && (
          <div
            style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}
            className="fixed z-[100] pointer-events-none px-3 py-1.5 rounded-lg bg-[#2C2C2E]/95 border border-[#FF4F5E]/60 text-xs font-medium text-white shadow-2xl flex items-center gap-2 max-w-[220px]"
          >
            <FolderInput className="w-3.5 h-3.5 text-[#FF4F5E] flex-shrink-0" />
            <span className="truncate">{dragGhost.title}</span>
          </div>
        )}

        {/* RIGHT-CLICK CONTEXT MENU */}
        {contextMenu && (() => {
          const targetNote = notes.find((n) => n && n.id === contextMenu.noteId);
          if (!targetNote) return null;
          const folderOptions = Array.from(
            new Set(["Notes", "Private", ...folders.map(([f]) => f)])
          ).sort((a, b) => a.localeCompare(b));

          return (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ left: contextMenu.x, top: contextMenu.y }}
              className="fixed z-[90] w-52 bg-[#262628]/95 backdrop-blur-xl border border-white/15 rounded-xl py-1.5 shadow-2xl text-[13px] text-[#EBEBF0]"
            >
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  handleCreateNote();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left"
              >
                <SquarePen className="w-3.5 h-3.5" />
                <span>New Note</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  handleDuplicateNote(targetNote);
                }}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left"
              >
                <CopyPlus className="w-3.5 h-3.5" />
                <span>Duplicate Note</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  openShareModal(targetNote);
                }}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share to Blog...</span>
              </button>

              <div className="my-1 border-t border-white/10" />

              <div
                className="relative"
                onMouseEnter={() => setShowMoveSubmenu(true)}
                onMouseLeave={() => setShowMoveSubmenu(false)}
              >
                <button
                  type="button"
                  onClick={() => setShowMoveSubmenu((prev) => !prev)}
                  className="w-full flex items-center justify-between px-3 py-1.5 hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left"
                >
                  <span className="flex items-center gap-2.5">
                    <FolderInput className="w-3.5 h-3.5" />
                    <span>Move to</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 opacity-75" />
                </button>

                {showMoveSubmenu && (
                  <div className="absolute left-full top-0 ml-1 w-48 max-h-64 overflow-y-auto bg-[#262628]/95 backdrop-blur-xl border border-white/15 rounded-xl py-1.5 shadow-2xl">
                    {folderOptions.map((fname) => {
                      const isCurrent = (targetNote.folder || "Notes") === fname;
                      return (
                        <button
                          key={fname}
                          type="button"
                          onClick={() => {
                            setContextMenu(null);
                            setShowMoveSubmenu(false);
                            handleMoveNoteToFolder(targetNote.id, fname);
                          }}
                          className={`w-full flex items-center justify-between px-3 py-1.5 hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left ${
                            isCurrent ? "text-[#FF4F5E] font-semibold" : ""
                          }`}
                        >
                          <span className="flex items-center gap-2 truncate">
                            <Folder className="w-3.5 h-3.5 flex-shrink-0" />
                            <span className="truncate">{fname}</span>
                          </span>
                          {isCurrent && <span className="text-[10px]">Current</span>}
                        </button>
                      );
                    })}
                    <div className="my-1 border-t border-white/10" />
                    <button
                      type="button"
                      onClick={() => {
                        const custom = window.prompt("New folder name:");
                        setContextMenu(null);
                        setShowMoveSubmenu(false);
                        if (custom && custom.trim()) {
                          handleMoveNoteToFolder(targetNote.id, custom.trim());
                        }
                      }}
                      className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left text-neutral-300"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>New Folder...</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="my-1 border-t border-white/10" />

              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  handleDeleteNote(targetNote.id);
                }}
                className="w-full flex items-center gap-2.5 px-3 py-1.5 text-[#FF4F5E] hover:bg-[#FF4F5E] hover:text-white transition-colors cursor-pointer text-left"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            </div>
          );
        })()}
        {/* SHARE TO BLOG MODAL */}
        {shareModalNote && (
          <div
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setShareModalNote(null);
            }}
            className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-[#262628] border border-white/10 rounded-2xl p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-[15px] font-semibold text-white flex items-center gap-2">
                  <Share2 className="w-4 h-4 text-[#FF4F5E]" />
                  Share to Zilog Blog
                </h3>
                <button
                  type="button"
                  onClick={() => setShareModalNote(null)}
                  className="text-neutral-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="text-xs text-neutral-400 mb-4 truncate">
                Note: <span className="text-neutral-100 font-medium">{shareModalNote.title}</span>
              </div>

              {shareError && (
                <div className="mb-3 px-3 py-2 rounded-lg bg-red-500/15 border border-red-500/30 text-xs text-red-300">
                  {shareError}
                </div>
              )}

              {!sharedUrlResult ? (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" />
                      Link Expiration
                    </label>
                    <select
                      value={shareExpiration}
                      onChange={(e) => setShareExpiration(e.target.value)}
                      className="w-full bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-xs text-neutral-100 focus:outline-none focus:border-[#FF4F5E]"
                    >
                      <option value="3600">1 Hour</option>
                      <option value="86400">24 Hours (1 Day)</option>
                      <option value="604800">7 Days</option>
                      <option value="2592000">30 Days</option>
                      <option value="never">Never (Permanent)</option>
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shareUseMasked}
                      onChange={(e) => setShareUseMasked(e.target.checked)}
                      className="accent-[#FF4F5E]"
                    />
                    Mask Credential Aliases before publishing
                  </label>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShareModalNote(null)}
                      className="px-3.5 py-2 rounded-lg text-xs text-neutral-400 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isSharingBlog}
                      onClick={handlePublishShare}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#FF4F5E] hover:bg-[#ff3647] text-white cursor-pointer disabled:opacity-50"
                    >
                      {isSharingBlog ? "Publishing..." : "Publish & Generate URL"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-xs text-emerald-300 font-medium">
                    Shareable URL ready!
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={sharedUrlResult.url}
                      className="flex-1 bg-[#1C1C1E] border border-white/10 rounded-lg px-3 py-2 text-xs text-neutral-100 select-all"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(sharedUrlResult.url);
                        showBanner("success", "Share URL copied!");
                      }}
                      className="px-3 py-2 rounded-lg text-xs font-semibold bg-[#FF4F5E] hover:bg-[#ff3647] text-white flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </button>
                  </div>
                  <div className="text-[11px] text-neutral-400">
                    {sharedUrlResult.expires_at
                      ? `Expires at: ${new Date(sharedUrlResult.expires_at).toLocaleString()}`
                      : "Expiration: Permanent (Never expires)"}
                  </div>
                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={() => setShareModalNote(null)}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#3A3A3D] hover:bg-[#48484C] text-white cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </AppErrorBoundary>
  );
}

export default App;