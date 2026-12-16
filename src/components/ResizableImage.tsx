import React, { useState, useRef } from "react";
import { NodeViewWrapper, NodeViewProps, ReactNodeViewRenderer } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import { AlignLeft, AlignCenter, AlignRight } from "lucide-react";

const ResizableImageView: React.FC<NodeViewProps> = ({ node, updateAttributes, selected }) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const [resizing, setResizing] = useState(false);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setResizing(true);

    const startX = e.clientX;
    const startWidth = imgRef.current?.offsetWidth || 300;

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(80, Math.min(1200, startWidth + deltaX));
      updateAttributes({ width: `${Math.round(newWidth)}px` });
    };

    const onMouseUp = () => {
      setResizing(false);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const align = node.attrs.align || "left";
  const wrapperAlignClass =
    align === "center"
      ? "flex justify-center"
      : align === "right"
      ? "flex justify-end"
      : "flex justify-start";

  return (
    <NodeViewWrapper className={`my-2 select-none ${wrapperAlignClass}`}>
      <div
        className={`relative inline-block rounded-lg overflow-hidden group transition-shadow ${
          selected || resizing ? "ring-2 ring-[#FF4F5E]" : ""
        }`}
      >
        <img
          ref={imgRef}
          src={node.attrs.src}
          alt={node.attrs.alt || ""}
          style={{ width: node.attrs.width || "auto", maxWidth: "100%", height: "auto" }}
          className="block rounded-lg"
        />

        {selected && (
          <div className="absolute top-2 left-2 flex items-center gap-1 bg-neutral-900/95 backdrop-blur-md px-2 py-1 rounded-md border border-white/15 text-[11px] text-white shadow-xl">
            {["25%", "50%", "75%", "100%"].map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => updateAttributes({ width: preset })}
                className={`px-1.5 py-0.5 rounded hover:bg-[#FF4F5E] transition-colors ${
                  node.attrs.width === preset ? "bg-[#FF4F5E] font-semibold" : "text-neutral-300"
                }`}
              >
                {preset}
              </button>
            ))}

            <div className="w-[1px] h-3.5 bg-white/15 mx-1" />

            <button
              type="button"
              onClick={() => updateAttributes({ align: "left" })}
              className={`p-1 rounded hover:bg-[#FF4F5E] ${align === "left" ? "bg-[#FF4F5E]" : ""}`}
              title="Align Left"
            >
              <AlignLeft className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => updateAttributes({ align: "center" })}
              className={`p-1 rounded hover:bg-[#FF4F5E] ${align === "center" ? "bg-[#FF4F5E]" : ""}`}
              title="Align Center"
            >
              <AlignCenter className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => updateAttributes({ align: "right" })}
              className={`p-1 rounded hover:bg-[#FF4F5E] ${align === "right" ? "bg-[#FF4F5E]" : ""}`}
              title="Align Right"
            >
              <AlignRight className="w-3 h-3" />
            </button>
          </div>
        )}

        <div
          onMouseDown={handleMouseDown}
          title="Drag to resize image"
          className="absolute bottom-2 right-2 w-4 h-4 bg-[#FF4F5E] border-2 border-white rounded-full cursor-nwse-resize opacity-0 group-hover:opacity-100 transition-opacity shadow-md"
        />
      </div>
    </NodeViewWrapper>
  );
};

export const ResizableImageExtension = Image.extend({
  addOptions() {
    return {
      ...this.parent?.(),
      inline: false,
      allowBase64: true,
      HTMLAttributes: this.parent?.()?.HTMLAttributes ?? {},
      resize: false as const,
    };
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: "100%",
        parseHTML: (el) => el.getAttribute("width") || el.style.width || "100%",
        renderHTML: (attrs) => ({
          width: attrs.width,
        }),
      },
      align: {
        default: "left",
        parseHTML: (el) => el.getAttribute("data-align") || "left",
        renderHTML: (attrs) => {
          const marginStyle =
            attrs.align === "center"
              ? "display: block; margin: 1em auto;"
              : attrs.align === "right"
              ? "display: block; margin-left: auto;"
              : "display: block;";
          return {
            "data-align": attrs.align,
            style: `width: ${attrs.width}; max-width: 100%; height: auto; ${marginStyle}`,
          };
        },
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});