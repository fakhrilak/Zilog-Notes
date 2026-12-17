import React, { useState, useMemo, useEffect, useRef } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import { Extension } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import CodeBlock from "@tiptap/extension-code-block";
import Underline from "@tiptap/extension-underline";
import TextAlign from "@tiptap/extension-text-align";
import Link from "@tiptap/extension-link";
import { TextStyle } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { ResizableImageExtension } from "./ResizableImage";
import { TableControls } from "./TableControls";
import { CredentialAlias } from "../types";
import {
  Undo2,
  Redo2,
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Strikethrough,
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignJustify,
  List,
  ListOrdered,
  CheckSquare,
  Quote,
  Terminal,
  Link as LinkIcon,
  Image as ImageIcon,
  Table as TableIcon,
  Minus,
  Highlighter,
  ShieldCheck,
  Hand,
} from "lucide-react";

interface NoteEditorProps {
  title: string;
  content: string;
  aliases: CredentialAlias[];
  onChange: (html: string) => void;
  onUploadImage: (file: File) => Promise<string>;
}

const aliasPluginKey = new PluginKey("credentialAliasHighlight");

function createAliasHighlightExtension(aliases: CredentialAlias[]) {
  return Extension.create({
    name: "credentialAliasHighlight",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: aliasPluginKey,
          props: {
            decorations(state) {
              const activeAliases = aliases.filter(
                (a) => a.secret.trim().length > 0 && a.alias.trim().length > 0
              );
              if (activeAliases.length === 0) return DecorationSet.empty;

              const decorations: Decoration[] = [];
              state.doc.descendants((node, pos) => {
                if (!node.isText || !node.text) return;
                const text = node.text;

                for (const item of activeAliases) {
                  const secret = item.secret.trim();
                  let searchFrom = 0;
                  while (searchFrom < text.length) {
                    const idx = text.indexOf(secret, searchFrom);
                    if (idx === -1) break;
                    const from = pos + idx;
                    const to = from + secret.length;
                    decorations.push(
                      Decoration.inline(from, to, {
                        class: "credential-alias-badge",
                        "data-alias": item.alias.trim(),
                        "data-secret": secret,
                      })
                    );
                    searchFrom = idx + secret.length;
                  }
                }
              });

              return DecorationSet.create(state.doc, decorations);
            },
          },
        }),
      ];
    },
  });
}

/**
 * Code block yang menggabungkan semua blok terpilih menjadi SATU blok terminal.
 * Command bawaan Tiptap mengubah tiap paragraf menjadi <pre> terpisah, sehingga
 * tampak ada jarak/spasi antar baris (dan hasil copy punya baris kosong).
 */
const JoinedCodeBlock = CodeBlock.extend({
  addCommands() {
    return {
      ...this.parent?.(),
      toggleCodeBlock:
        (attributes) =>
        ({ state, dispatch }) => {
          const { schema, selection, doc } = state;
          const codeBlockType = schema.nodes.codeBlock;
          const paragraphType = schema.nodes.paragraph;
          if (!codeBlockType || !paragraphType) return false;

          const { $from, $to } = selection;

          const replaceCodeBlockWithParagraphs = (
            startPos: number,
            node: typeof $from.parent
          ) => {
            const lines = node.textContent.split("\n");
            const paragraphs = lines.map((line) =>
              paragraphType.create(null, line.length ? schema.text(line) : null)
            );
            const tr = state.tr.replaceWith(
              startPos,
              startPos + node.nodeSize,
              paragraphs
            );
            const totalSize = paragraphs.reduce((sum, p) => sum + p.nodeSize, 0);
            const endPos = startPos + totalSize;
            const cursorPos = Math.max(
              1,
              Math.min(endPos - 1, tr.doc.content.size - 1)
            );
            tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos), -1));
            if (dispatch) dispatch(tr.scrollIntoView());
            return true;
          };

          // Selection berupa NodeSelection tepat pada code block
          if (
            selection instanceof NodeSelection &&
            selection.node.type === codeBlockType
          ) {
            return replaceCodeBlockWithParagraphs(selection.from, selection.node);
          }

          // Cursor/seleksi berada di dalam code block -> ubah balik ke paragraf per baris
          for (let depth = $from.depth; depth > 0; depth--) {
            if ($from.node(depth).type === codeBlockType) {
              return replaceCodeBlockWithParagraphs(
                $from.before(depth),
                $from.node(depth)
              );
            }
          }

          // Ambil seluruh blok level-atas yang tersentuh seleksi
          const startPos = $from.depth >= 1 ? $from.before(1) : $from.pos;
          const endPos = $to.depth >= 1 ? $to.after(1) : $to.pos;
          if (startPos >= endPos) return false;

          const text = doc.textBetween(startPos, endPos, "\n", (leaf) =>
            leaf.type.name === "hardBreak" ? "\n" : ""
          );
          const codeNode = codeBlockType.create(
            attributes ?? null,
            text.length > 0 ? schema.text(text) : null
          );
          const tr = state.tr.replaceWith(startPos, endPos, codeNode);
          const cursorPos = Math.max(
            1,
            Math.min(startPos + 1 + text.length, tr.doc.content.size - 1)
          );
          tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos), -1));
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        },
    };
  },
});

export const NoteEditor: React.FC<NoteEditorProps> = ({
  content,
  aliases,
  onChange,
  onUploadImage,
}) => {
  const [hoveredAlias, setHoveredAlias] = useState<{
    alias: string;
    secret: string;
    x: number;
    y: number;
  } | null>(null);
  const [isPanMode, setIsPanMode] = useState<boolean>(false);
  const [isSpacePanning, setIsSpacePanning] = useState<boolean>(false);
  const [isDraggingPan, setIsDraggingPan] = useState<boolean>(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panStartRef = useRef<{
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const aliasExtension = useMemo(
    () => createAliasHighlightExtension(aliases),
    [aliases]
  );

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          codeBlock: false,
        }),
        JoinedCodeBlock,
        Underline,
        TextStyle,
        Color,
        Highlight.configure({ multicolor: true }),
        TextAlign.configure({
          types: ["heading", "paragraph"],
        }),
        Link.configure({
          openOnClick: false,
          HTMLAttributes: {
            class: "text-[#FF4F5E] underline hover:text-[#ff7581]",
          },
        }),
        TaskList,
        TaskItem.configure({ nested: true }),
        ResizableImageExtension,
        Table.configure({
          resizable: true,
          HTMLAttributes: {
            class: "border-collapse table-fixed border border-[#38383C] my-3",
          },
        }),
        TableRow,
        TableHeader.configure({
          HTMLAttributes: {
            class:
              "border border-[#38383C] bg-[#27272A] px-3 py-1.5 text-left font-semibold text-xs text-neutral-200",
          },
        }),
        TableCell.configure({
          HTMLAttributes: {
            class: "border border-[#38383C] px-3 py-1.5 align-top text-sm",
          },
        }),
        aliasExtension,
      ],
      content,
      autofocus: content === "<p></p>" ? "end" : false,
      editorProps: {
        // Copy teks polos: satu newline per baris/paragraf (bukan "\n\n")
        clipboardTextSerializer: (slice) =>
          slice.content.textBetween(0, slice.content.size, "\n", (leaf) =>
            leaf.type.name === "hardBreak" ? "\n" : ""
          ),
      },
      onUpdate: ({ editor }) => {
        onChange(editor.getHTML());
      },
    },
    [aliasExtension]
  );

  useEffect(() => {
    if (!editor || editor.isFocused) return;
    if (content !== editor.getHTML()) {
      editor.commands.setContent(content, { emitUpdate: false });
    }
  }, [content, editor]);

  const isPanReady = isPanMode || isSpacePanning;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isPanMode) {
        setIsPanMode(false);
        return;
      }
      if (e.code === "Space" && !e.repeat) {
        const active = document.activeElement as HTMLElement | null;
        const isTypingTarget =
          editor?.isFocused ||
          active?.tagName === "INPUT" ||
          active?.tagName === "TEXTAREA" ||
          active?.isContentEditable;
        if (!isTypingTarget) {
          e.preventDefault();
          setIsSpacePanning(true);
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setIsSpacePanning(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [editor, isPanMode]);

  useEffect(() => {
    if (!isDraggingPan) return;
    document.body.style.cursor = "grabbing";
    const onMouseMove = (e: MouseEvent) => {
      const el = canvasRef.current;
      const start = panStartRef.current;
      if (!el || !start) return;
      el.scrollLeft = start.scrollLeft - (e.clientX - start.startX);
      el.scrollTop = start.scrollTop - (e.clientY - start.startY);
    };
    const onMouseUp = () => {
      panStartRef.current = null;
      setIsDraggingPan(false);
      document.body.style.cursor = "";
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [isDraggingPan]);

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !editor) return;
    const url = await onUploadImage(file);
    editor.chain().focus().setImage({ src: url }).run();
  };

  const handleSetLink = () => {
    if (!editor) return;
    const previousUrl = editor.getAttributes("link").href || "";
    const url = window.prompt("Enter link URL:", previousUrl);
    if (url === null) return;
    if (url === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  };

  const handleMouseOver = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const badge = target?.closest(".credential-alias-badge") as HTMLElement | null;
    if (!badge) return;
    const aliasName = badge.getAttribute("data-alias") || "";
    const secretVal = badge.getAttribute("data-secret") || "";
    const rect = badge.getBoundingClientRect();
    setHoveredAlias((prev) => {
      if (
        prev &&
        prev.alias === aliasName &&
        prev.secret === secretVal &&
        Math.abs(prev.x - rect.left) < 1 &&
        Math.abs(prev.y - (rect.top - 8)) < 1
      ) {
        return prev;
      }
      return {
        alias: aliasName,
        secret: secretVal,
        x: rect.left,
        y: rect.top - 8,
      };
    });
  };

  const handleMouseOut = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const badge = target?.closest(".credential-alias-badge");
    if (!badge) return;
    const related = e.relatedTarget as Node | null;
    if (related && badge.contains(related)) return;
    setHoveredAlias(null);
  };

  const btnClass = (active: boolean) =>
    `p-1.5 rounded-md transition-colors cursor-pointer ${
      active
        ? "bg-[#FF4F5E] text-white"
        : "text-neutral-300 hover:bg-white/[0.08] hover:text-white"
    }`;

  return (
    <div
      onMouseOver={handleMouseOver}
      onMouseOut={handleMouseOut}
      onMouseLeave={() => setHoveredAlias(null)}
      className="flex flex-col h-full bg-[#1C1C1E] text-[#EBEBF0] relative"
    >
      {/* Floating Hover Tooltip untuk Credential Alias */}
      {hoveredAlias && (
        <div
          style={{
            position: "fixed",
            left: `${Math.max(12, hoveredAlias.x)}px`,
            top: `${Math.max(12, hoveredAlias.y)}px`,
            transform: "translateY(-100%)",
          }}
          className="z-50 pointer-events-none px-3 py-1.5 rounded-lg bg-[#2C2C2E]/95 backdrop-blur-md border border-emerald-500/40 shadow-2xl text-[11px]"
        >
          <div className="flex items-center gap-1.5 text-emerald-400 font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Aliased Credential</span>
          </div>
          <div className="mt-0.5 font-mono text-neutral-200">
            <span className="text-neutral-400">Original: </span>
            <span className="text-white font-medium">{hoveredAlias.secret}</span>
          </div>
          <div className="font-mono text-emerald-300">
            <span className="text-neutral-400">Published as: </span>
            <span>{hoveredAlias.alias}</span>
          </div>
        </div>
      )}

      {/* TOOLBAR */}
      <div className="flex flex-wrap items-center gap-0.5 px-6 py-2 border-y border-[#2C2C2E] bg-[#222225]">
        <button
          type="button"
          onClick={() => editor?.chain().focus().undo().run()}
          className={btnClass(false)}
          title="Undo (Cmd+Z)"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().redo().run()}
          className={btnClass(false)}
          title="Redo (Cmd+Shift+Z)"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <div className="h-4 w-[1px] bg-white/10 mx-1" />

        <select
          value={
            editor?.isActive("heading", { level: 1 })
              ? "1"
              : editor?.isActive("heading", { level: 2 })
              ? "2"
              : editor?.isActive("heading", { level: 3 })
              ? "3"
              : "0"
          }
          onChange={(e) => {
            const val = Number(e.target.value);
            if (!editor) return;
            if (val === 0) editor.chain().focus().setParagraph().run();
            else editor.chain().focus().toggleHeading({ level: val as 1 | 2 | 3 }).run();
          }}
          className="bg-[#2C2C30] text-xs text-neutral-200 px-2 py-1 rounded-md border border-white/10 focus:outline-none focus:border-[#FF4F5E] mr-1 cursor-pointer"
        >
          <option value="0">Normal</option>
          <option value="1">Major Heading (H1)</option>
          <option value="2">Heading (H2)</option>
          <option value="3">Subheading (H3)</option>
        </select>

        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBold().run()}
          className={btnClass(!!editor?.isActive("bold"))}
          title="Bold (Cmd+B)"
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          className={btnClass(!!editor?.isActive("italic"))}
          title="Italic (Cmd+I)"
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
          className={btnClass(!!editor?.isActive("underline"))}
          title="Underline (Cmd+U)"
        >
          <UnderlineIcon className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleStrike().run()}
          className={btnClass(!!editor?.isActive("strike"))}
          title="Strikethrough"
        >
          <Strikethrough className="w-3.5 h-3.5" />
        </button>

        <label
          className="p-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer flex items-center text-neutral-300 hover:text-white"
          title="Text Color"
        >
          <span className="text-xs font-bold underline decoration-[#FF4F5E] px-0.5">A</span>
          <input
            type="color"
            onChange={(e) => editor?.chain().focus().setColor(e.target.value).run()}
            className="w-0 h-0 opacity-0"
          />
        </label>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleHighlight({ color: "#FF4F5E44" }).run()}
          className={btnClass(!!editor?.isActive("highlight"))}
          title="Highlight"
        >
          <Highlighter className="w-3.5 h-3.5" />
        </button>

        <div className="h-4 w-[1px] bg-white/10 mx-1" />

        <button
          type="button"
          onClick={() => editor?.chain().focus().setTextAlign("left").run()}
          className={btnClass(!!editor?.isActive({ textAlign: "left" }))}
          title="Align Left"
        >
          <AlignLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().setTextAlign("center").run()}
          className={btnClass(!!editor?.isActive({ textAlign: "center" }))}
          title="Align Center"
        >
          <AlignCenter className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().setTextAlign("right").run()}
          className={btnClass(!!editor?.isActive({ textAlign: "right" }))}
          title="Align Right"
        >
          <AlignRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().setTextAlign("justify").run()}
          className={btnClass(!!editor?.isActive({ textAlign: "justify" }))}
          title="Justify"
        >
          <AlignJustify className="w-3.5 h-3.5" />
        </button>

        <div className="h-4 w-[1px] bg-white/10 mx-1" />

        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          className={btnClass(!!editor?.isActive("bulletList"))}
          title="Bullet List"
        >
          <List className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          className={btnClass(!!editor?.isActive("orderedList"))}
          title="Numbered List"
        >
          <ListOrdered className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleTaskList().run()}
          className={btnClass(!!editor?.isActive("taskList"))}
          title="Checklist"
        >
          <CheckSquare className="w-3.5 h-3.5" />
        </button>

        <div className="h-4 w-[1px] bg-white/10 mx-1" />

        <button
          type="button"
          onClick={handleSetLink}
          className={btnClass(!!editor?.isActive("link"))}
          title="Insert / Edit Link"
        >
          <LinkIcon className="w-3.5 h-3.5" />
        </button>

        <label
          className="p-1.5 rounded-md hover:bg-white/[0.08] text-neutral-300 hover:text-white cursor-pointer"
          title="Insert Resizable Image"
        >
          <ImageIcon className="w-3.5 h-3.5" />
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleImagePick}
          />
        </label>

        <button
          type="button"
          onClick={() =>
            editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
          className={btnClass(!!editor?.isActive("table"))}
          title="Insert Resizable Table"
        >
          <TableIcon className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          className={btnClass(!!editor?.isActive("blockquote"))}
          title="Quote"
        >
          <Quote className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          className={btnClass(!!editor?.isActive("codeBlock"))}
          title="Terminal / Monostyled Block"
        >
          <Terminal className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          className={btnClass(false)}
          title="Horizontal Divider"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-white/10 mx-1" />

        <button
          type="button"
          onClick={() => setIsPanMode((prev) => !prev)}
          className={btnClass(isPanMode)}
          title="Hand Tool / Pan Canvas (or Middle-Click / Space outside text)"
        >
          <Hand className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* EDITOR CANVAS */}
      <div
        ref={canvasRef}
        onMouseDown={(e) => {
          const isMiddleClick = e.button === 1;
          if (isPanReady || isMiddleClick) {
            if (e.button !== 0 && !isMiddleClick) return;
            const el = canvasRef.current;
            if (!el) return;
            e.preventDefault();
            panStartRef.current = {
              startX: e.clientX,
              startY: e.clientY,
              scrollLeft: el.scrollLeft,
              scrollTop: el.scrollTop,
            };
            setIsDraggingPan(true);
            return;
          }
          if (e.button !== 0 || !editor) return;
          const target = e.target as HTMLElement | null;
          if (!target) return;
          // Jangan pernah reset seleksi saat drag-select berakhir di padding;
          // hanya fokus ke akhir saat benar-benar klik area kosong di luar konten.
          if (
            !target.closest(".ProseMirror") &&
            !target.closest("button, input, select, textarea, label, a")
          ) {
            e.preventDefault();
            editor.commands.focus("end");
          }
        }}
        className={`flex-1 overflow-auto px-8 py-5 ${
          isDraggingPan
            ? "cursor-grabbing select-none [&_.ProseMirror]:pointer-events-none"
            : isPanReady
              ? "cursor-grab select-none [&_.ProseMirror]:pointer-events-none"
              : "cursor-text"
        }`}
      >
        <TableControls editor={editor} />
        <EditorContent
          editor={editor}
          className={`prose prose-invert max-w-none min-h-full focus:outline-none ${
            isPanReady || isDraggingPan ? "select-none" : "select-text"
          }`}
        />
      </div>
    </div>
  );
};