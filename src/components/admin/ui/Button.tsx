import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "../../../lib/utils";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors select-none " +
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sosika-cyan/50 disabled:opacity-50 disabled:pointer-events-none",
  {
    variants: {
      variant: {
        primary: "bg-sosika-cyan text-on-accent hover:brightness-95",
        secondary: "bg-elevated text-content border border-edge-2 hover:bg-surface-2",
        ghost: "text-content-tertiary hover:text-content hover:bg-surface-2",
        danger: "bg-red-500/10 text-danger-ink border border-red-500/25 hover:bg-red-500/15",
        success: "bg-emerald-500/10 text-emerald-ink border border-emerald-500/25 hover:bg-emerald-500/15",
      },
      size: {
        sm: "h-8 px-2.5 text-[13px]",
        md: "h-9 px-3.5 text-sm",
        icon: "h-8 w-8",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  }
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, loading, disabled, children, type = "button", ...props }, ref) => (
  <button ref={ref} type={type} disabled={disabled || loading} className={cn(buttonVariants({ variant, size }), className)} {...props}>
    {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
    {children}
  </button>
));
Button.displayName = "Button";
