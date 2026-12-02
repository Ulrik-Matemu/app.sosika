import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "../../../../components/admin/ui";

/** Sign-in details shown once, with a copy button, so the admin can pass them on. */
export function SecretBox({ lines }: { lines: { label: string; value: string }[] }) {
  const [copied, setCopied] = useState(false);
  const text = lines.map((l) => `${l.label}: ${l.value}`).join("\n");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the text is still on screen */
    }
  };
  return (
    <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-3">
      <p className="mb-2 text-xs text-amber-ink">Give them these now. For safety they aren't shown again and aren't saved anywhere readable.</p>
      <pre className="whitespace-pre-wrap break-all font-mono text-sm text-content">{text}</pre>
      <Button size="sm" className="mt-2" onClick={copy}>
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
