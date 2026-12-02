import { useCallback, useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";

export interface LightboxImage {
  key: string;
  label: string;
  url: string;
}

/** Full-screen document viewer: arrows (or ← →) between photos, click to zoom, Esc to close. */
export function Lightbox({ images, index, onIndex, onClose }: { images: LightboxImage[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const [zoom, setZoom] = useState(false);
  const img = images[index];
  const go = useCallback((d: number) => { setZoom(false); onIndex((index + d + images.length) % images.length); }, [index, images.length, onIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  if (!img) return null;
  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/85" />
        <Dialog.Content className="fixed inset-0 z-[60] flex flex-col outline-none" aria-describedby={undefined}>
          <div className="flex items-center justify-between gap-3 px-4 py-3 text-white">
            <Dialog.Title className="text-sm font-medium">
              {img.label} <span className="text-white/60">({index + 1} of {images.length})</span>
            </Dialog.Title>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setZoom((z) => !z)} className="rounded-md p-2 hover:bg-white/10" aria-label={zoom ? "Zoom out" : "Zoom in"}>
                {zoom ? <ZoomOut className="h-5 w-5" /> : <ZoomIn className="h-5 w-5" />}
              </button>
              <Dialog.Close className="rounded-md p-2 hover:bg-white/10" aria-label="Close"><X className="h-5 w-5" /></Dialog.Close>
            </div>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-12 pb-6">
            {images.length > 1 && (
              <>
                <button type="button" onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Previous photo"><ChevronLeft className="h-6 w-6" /></button>
                <button type="button" onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Next photo"><ChevronRight className="h-6 w-6" /></button>
              </>
            )}
            <img
              src={img.url}
              alt={img.label}
              referrerPolicy="no-referrer"
              onClick={() => setZoom((z) => !z)}
              className={zoom ? "max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}
              style={zoom ? { width: "180%" } : undefined}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
