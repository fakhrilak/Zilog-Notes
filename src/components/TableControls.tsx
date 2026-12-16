import React from "react";
import { Editor } from "@tiptap/react";
import { Plus, Trash2, Columns, Rows } from "lucide-react";

interface TableControlsProps {
  editor: Editor | null;
}

export const TableControls: React.FC<TableControlsProps> = ({ editor }) => {
  if (!editor || !editor.isActive("table")) return null;

  const setTableWidth = (width: string) => {
    const dom = editor.view.dom.querySelector(
      "table.ProseMirror-selectednode, .tableWrapper table"
    ) as HTMLElement | null;
    if (dom) {
      dom.style.width = width;
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 mb-3 rounded-lg bg-[#252528] border border-white/10 text-xs text-neutral-200 shadow-md">
      <span className="text-neutral-400 font-medium mr-1">Table Width:</span>
      {["50%", "75%", "100%"].map((w) => (
        <button
          key={w}
          type="button"
          onClick={() => setTableWidth(w)}
          className="px-2 py-0.5 rounded bg-neutral-800 hover:bg-[#FF4F5E] hover:text-white transition-colors"
        >
          {w}
        </button>
      ))}

      <div className="h-4 w-[1px] bg-white/10 mx-1" />

      <button
        type="button"
        onClick={() => editor.chain().focus().addColumnAfter().run()}
        className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-white/10"
        title="Add Column"
      >
        <Columns className="w-3.5 h-3.5 text-[#FF4F5E]" />
        <Plus className="w-3 h-3" />
      </button>

      <button
        type="button"
        onClick={() => editor.chain().focus().deleteColumn().run()}
        className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-white/10 text-neutral-400 hover:text-red-400"
        title="Delete Column"
      >
        <Columns className="w-3.5 h-3.5" />
        <Trash2 className="w-3 h-3" />
      </button>

      <button
        type="button"
        onClick={() => editor.chain().focus().addRowAfter().run()}
        className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-white/10"
        title="Add Row"
      >
        <Rows className="w-3.5 h-3.5 text-[#FF4F5E]" />
        <Plus className="w-3 h-3" />
      </button>

      <button
        type="button"
        onClick={() => editor.chain().focus().deleteRow().run()}
        className="flex items-center gap-1 px-2 py-0.5 rounded hover:bg-white/10 text-neutral-400 hover:text-red-400"
        title="Delete Row"
      >
        <Rows className="w-3.5 h-3.5" />
        <Trash2 className="w-3 h-3" />
      </button>

      <button
        type="button"
        onClick={() => editor.chain().focus().deleteTable().run()}
        className="ml-auto px-2 py-0.5 rounded bg-red-500/20 text-red-400 hover:bg-red-500 hover:text-white transition-colors"
      >
        Remove Table
      </button>
    </div>
  );
};