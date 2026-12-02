import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DEFAULT_DESCRIPTION_HEADING, fetchAutoDescription, fetchDescriptionHeading } from "@/lib/notices";
import { AlignLeft, ChevronDown, ChevronRight } from "lucide-react";

const HEAD_FONT = { fontFamily: "'Baloo Da 2', 'Hind Siliguri', 'Noto Sans Bengali', sans-serif" } as const;
const BODY_FONT = { fontFamily: "'Hind Siliguri', 'Noto Sans Bengali', sans-serif" } as const;

const LONG_TEXT_LIMIT = 130;

export function DescriptionBox({ text, inline = false }: { text: string; inline?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);
  const { data: heading = DEFAULT_DESCRIPTION_HEADING } = useQuery({
    queryKey: ["site", "description-heading"],
    queryFn: fetchDescriptionHeading,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const { data: autoText = "" } = useQuery({
    queryKey: ["site", "auto-description"],
    queryFn: fetchAutoDescription,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  // The post's own description wins; otherwise show the auto description.
  const content = (text || "").trim() || autoText.trim();

  // Inline version: find out whether the 2-line clamp actually cuts the text,
  // so the "More" button is only shown when there is more to read.
  useEffect(() => {
    if (!inline || expanded) return;
    const el = textRef.current;
    if (!el) return;
    const check = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    check();
    window.addEventListener("resize", check);
    if (typeof document !== "undefined" && (document as any).fonts?.ready) {
      (document as any).fonts.ready.then(check).catch(() => {});
    }
    return () => window.removeEventListener("resize", check);
  }, [inline, expanded, content]);

  if (!content) return null;

  const isLong = content.length > LONG_TEXT_LIMIT;

  // Plain version used inside the post page's details card: no box, no
  // heading, two lines of text with "More" sitting at the end of the second
  // line (where the "..." would be).
  if (inline) {
    return (
      <div className="mt-2">
        <div className="relative">
          <p
            ref={textRef}
            style={BODY_FONT}
            className={`text-[13px] font-medium leading-[1.7] text-white/70 whitespace-pre-line break-words ${
              expanded ? "" : "line-clamp-2"
            }`}
          >
            {content}
          </p>
          {!expanded && clamped && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              style={BODY_FONT}
              className="absolute bottom-0 right-0 flex items-center gap-0.5 pl-10 text-[13px] font-bold leading-[1.7] text-red-400 bg-gradient-to-l from-[#0a0a0a] from-60% to-transparent transition active:scale-95"
            >
              More
              <ChevronRight size={14} />
            </button>
          )}
        </div>
        {expanded && (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            style={BODY_FONT}
            className="mt-1 ml-auto flex items-center gap-0.5 text-[13px] font-bold text-red-400 transition active:scale-95"
          >
            Less
            <ChevronRight size={14} className="-rotate-90" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="relative mt-3 max-w-2xl overflow-hidden rounded-xl border border-purple-500/25 bg-gradient-to-b from-purple-500/[0.08] to-white/[0.02] p-3 shadow-[0_0_24px_-14px_rgba(168,85,247,0.45)]">
      <div className="pointer-events-none absolute -top-12 -right-12 h-32 w-32 rounded-full bg-pink-500/15 blur-3xl" />

      <div className="relative mb-1.5 flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-purple-600 to-pink-500 shadow-md shadow-pink-500/25">
          <AlignLeft size={12} className="text-white" />
        </span>
        <div>
          <h3
            style={HEAD_FONT}
            className="bg-gradient-to-r from-white via-purple-200 to-pink-300 bg-clip-text text-sm font-extrabold leading-tight text-transparent"
          >
            {heading}
          </h3>
          <div className="mt-0.5 h-0.5 w-6 rounded-full bg-gradient-to-r from-purple-500 to-pink-400" />
        </div>
      </div>

      <p
        style={BODY_FONT}
        className={`relative text-[12.5px] sm:text-sm font-medium leading-[1.6] text-white/75 whitespace-pre-line break-words ${
          isLong && !expanded ? "line-clamp-2" : ""
        }`}
      >
        {content}
      </p>

      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={BODY_FONT}
          className="relative mt-1.5 inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] font-bold text-pink-300 transition hover:border-pink-400/40 hover:bg-pink-400/10 active:scale-95"
        >
          {expanded ? "কম দেখুন" : "আরও দেখুন"}
          <ChevronDown size={12} className={`transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  );
}
