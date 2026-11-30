/**
 * Toasts and confirm dialogs for the console (replaces alert() / confirm()).
 *
 *   const notify = useNotify();   notify.success("Saved"); notify.error("Couldn't save", err)
 *   const confirm = useConfirm(); if (await confirm({ title: "Delete?", tone: "danger" })) ...
 *
 * Mount <AdminFeedback /> once (AdminApp does).
 */
import { createContext, useCallback, useContext, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "../../../lib/utils";
import { Button } from "./Button";

type ToastKind = "success" | "error" | "info";
interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  description?: string;
}

let toasts: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function push(kind: ToastKind, title: string, description?: string) {
  const id = nextId++;
  toasts = [...toasts.slice(-3), { id, kind, title, description }];
  emit();
  setTimeout(() => dismiss(id), kind === "error" ? 7000 : 3500);
}
function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : e ? String(e) : undefined);

export const notify = {
  success: (title: string, description?: string) => push("success", title, description),
  info: (title: string, description?: string) => push("info", title, description),
  error: (title: string, err?: unknown) => push("error", title, errorText(err)),
};

export const useNotify = () => notify;

function Toasts() {
  const items = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => toasts
  );
  const icon = { success: <CheckCircle2 className="h-4 w-4 text-emerald-ink" />, error: <XCircle className="h-4 w-4 text-danger-ink" />, info: <Info className="h-4 w-4 text-accent-ink" /> };
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-edge-2 bg-elevated px-3.5 py-3 shadow-lg animate-in fade-in-0 slide-in-from-bottom-2">
          <span className="mt-0.5">{icon[t.kind]}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-content">{t.title}</p>
            {t.description && <p className="mt-0.5 text-xs text-content-muted break-words">{t.description}</p>}
          </div>
          <button type="button" onClick={() => dismiss(t.id)} className="text-content-faint hover:text-content" aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}

interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
}

const ConfirmContext = createContext<((o: ConfirmOptions) => Promise<boolean>) | null>(null);

export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error("useConfirm needs <AdminFeedback>");
  return ctx;
}

export function AdminFeedback({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const confirm = useCallback((o: ConfirmOptions) => {
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = (v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    setOpts(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Toasts />
      <AlertDialog.Root open={Boolean(opts)} onOpenChange={(o) => !o && close(false)}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-[55] bg-scrim animate-in fade-in-0" />
          <AlertDialog.Content className="fixed left-1/2 top-1/2 z-[56] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-edge-2 bg-elevated p-5 text-content shadow-xl animate-in fade-in-0 zoom-in-95">
            <div className="flex gap-3">
              {opts?.tone === "danger" && (
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-500/10 text-danger-ink">
                  <AlertTriangle className="h-4 w-4" />
                </span>
              )}
              <div className="min-w-0">
                <AlertDialog.Title className="text-base font-semibold">{opts?.title}</AlertDialog.Title>
                <AlertDialog.Description asChild>
                  <div className={cn("mt-1 text-sm text-content-muted", !opts?.description && "sr-only")}>{opts?.description || opts?.title}</div>
                </AlertDialog.Description>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button onClick={() => close(false)}>{opts?.cancelLabel || "Cancel"}</Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button variant={opts?.tone === "danger" ? "danger" : "primary"} onClick={() => close(true)}>
                  {opts?.confirmLabel || "Confirm"}
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </ConfirmContext.Provider>
  );
}
