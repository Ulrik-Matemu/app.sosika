import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "../../../lib/utils";

/** Side panel for a record's details and edits; the list stays in view behind it. */
export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = "max-w-xl",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          className={cn(
            "fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-edge-2 bg-elevated text-content shadow-xl outline-none",
            "data-[state=open]:animate-in data-[state=open]:slide-in-from-right",
            width
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-edge-2 px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold text-content">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-0.5 text-xs text-content-muted">{description}</Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">Details</Dialog.Description>
              )}
            </div>
            <Dialog.Close className="rounded-md p-1 text-content-muted hover:bg-surface-2 hover:text-content" aria-label="Close">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-edge-2 px-5 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Label/value rows inside a sheet. */
export function DetailList({ items }: { items: { label: ReactNode; value: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-edge-1 rounded-lg border border-edge-2">
      {items.map((it, i) => (
        <div key={i} className="flex items-start justify-between gap-4 px-3 py-2 text-sm">
          <dt className="text-content-muted shrink-0">{it.label}</dt>
          <dd className="text-right text-content-secondary break-words min-w-0">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}
