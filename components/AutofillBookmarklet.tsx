"use client";

import { useCallback, useState } from "react";
import { bookmarkletName, toBookmarkletUrl } from "@/lib/worker/ats/bookmarklet";

interface AutofillBookmarkletProps {
  script: string;
  company?: string | null;
}

export default function AutofillBookmarklet({ script, company }: AutofillBookmarkletProps) {
  const url = toBookmarkletUrl(script);
  const [clicked, setClicked] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  // React 19 (el que usa el App Router) bloquea href="javascript:..." escrito en JSX,
  // así que la URL se asigna directamente al nodo.
  const setHref = useCallback(
    (node: HTMLAnchorElement | null) => node?.setAttribute("href", url),
    [url]
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    setTimeout(() => setCopyState("idle"), 3000);
  }

  return (
    <div className="flex flex-col items-center gap-2">
      <a
        ref={setHref}
        draggable
        onClick={(e) => {
          // Aquí no hay formulario que rellenar: el marcador se usa en la página de la oferta.
          e.preventDefault();
          setClicked(true);
        }}
        className="cursor-grab rounded-lg border border-dashed border-emerald-500 bg-emerald-950/50 px-5 py-2.5 text-sm font-semibold text-emerald-300 hover:bg-emerald-900/60 active:cursor-grabbing"
      >
        {bookmarkletName(company)}
      </a>

      <p role="status" className="text-[11px] text-amber-300 empty:hidden">
        {clicked ? "No hagas clic aquí: arrastra el botón a tu barra de marcadores." : ""}
      </p>

      <button type="button" onClick={handleCopy} className="text-[11px] text-slate-400 underline hover:text-slate-200">
        {copyState === "copied"
          ? "✓ Enlace copiado: crea un marcador y pégalo en el campo URL"
          : copyState === "failed"
            ? "No se pudo copiar. Arrastra el botón a la barra de marcadores"
            : "¿No puedes arrastrar? Copiar el enlace del marcador"}
      </button>
    </div>
  );
}
