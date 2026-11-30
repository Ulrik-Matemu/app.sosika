/**
 * The admin console: /admin/* (lazy-loaded from App.tsx, so customers never
 * download it). Sidebar + one URL per section; sections come from nav.tsx.
 */
import { Suspense, useEffect, useMemo, useState } from "react";
import { NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { LogOut, Menu, Monitor, Moon, Search, Sun, X } from "lucide-react";
import AdminAuthGuard from "../../components/my-components/AdminAuthGuard";
import { AdminFeedback, EmptyState, Skeleton } from "../../components/admin/ui";
import { cn } from "../../lib/utils";
import { useTheme, type ThemeMode } from "../../context/ThemeContext";
import { auth } from "../../firebase";
import posthog from "../../lib/posthog";
import { ADMIN_NAV, ALL_SECTIONS } from "./nav";

function Wordmark() {
  return (
    <div className="flex items-baseline gap-1.5 px-2">
      <span className="font-brand text-[22px] font-black leading-none tracking-tight text-content">Sosika</span>
      <span className="text-xs font-medium text-content-muted">Admin</span>
    </div>
  );
}

function ThemeSwitch() {
  const { mode, setMode } = useTheme();
  const options: { key: ThemeMode; icon: typeof Sun; label: string }[] = [
    { key: "light", icon: Sun, label: "Light" },
    { key: "dark", icon: Moon, label: "Dark" },
    { key: "system", icon: Monitor, label: "System" },
  ];
  return (
    <div className="inline-flex rounded-lg border border-edge-2 bg-surface-1 p-0.5" role="radiogroup" aria-label="Theme">
      {options.map(({ key, icon: Icon, label }) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={mode === key}
          title={label}
          onClick={() => setMode(key)}
          className={cn("rounded-md p-1.5 transition-colors", mode === key ? "bg-elevated text-content shadow-sm" : "text-content-muted hover:text-content")}
        >
          <Icon className="h-3.5 w-3.5" />
        </button>
      ))}
    </div>
  );
}

function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
      {ADMIN_NAV.map((group, gi) => (
        <div key={gi}>
          {group.label && <p className="mb-1.5 px-2 text-[11px] font-medium uppercase tracking-wide text-content-faint">{group.label}</p>}
          <ul className="space-y-0.5">
            {group.sections.map((s) => (
              <li key={s.path}>
                <NavLink
                  to={s.path ? `/admin/${s.path}` : "/admin"}
                  end={!s.path}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] font-medium transition-colors",
                      isActive ? "bg-surface-3 text-content" : "text-content-tertiary hover:bg-surface-2 hover:text-content"
                    )
                  }
                >
                  <s.icon className="h-4 w-4 shrink-0" />
                  {s.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function SidebarFooter({ logout }: { logout: () => Promise<void> }) {
  const email = auth.currentUser?.email || "";
  return (
    <div className="space-y-3 border-t border-edge-2 p-3">
      <ThemeSwitch />
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-content-muted" title={email}>
          {email}
        </span>
        <button type="button" onClick={() => void logout()} className="rounded-md p-1.5 text-content-muted hover:bg-surface-2 hover:text-content" title="Sign out">
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** ⌘K / Ctrl+K / "/": jump to a section, or search orders. */
function QuickSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);

  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    const sections = ALL_SECTIONS.filter((s) => !term || `${s.label} ${s.keywords || ""}`.toLowerCase().includes(term)).map((s) => ({
      key: `s:${s.path}`,
      label: s.label,
      hint: "Section",
      icon: s.icon,
      go: () => navigate(s.path ? `/admin/${s.path}` : "/admin"),
    }));
    const orderSearch = term
      ? [{ key: "orders", label: `Search orders for “${q.trim()}”`, hint: "Orders", icon: Search, go: () => navigate(`/admin/orders?q=${encodeURIComponent(q.trim())}`) }]
      : [];
    return [...sections, ...orderSearch];
  }, [q, navigate]);

  useEffect(() => {
    setActive(0);
  }, [q]);
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);

  const run = (i: number) => {
    results[i]?.go();
    onOpenChange(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-scrim animate-in fade-in-0" />
        <Dialog.Content className="fixed left-1/2 top-[12vh] z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 overflow-hidden rounded-xl border border-edge-2 bg-elevated shadow-xl outline-none animate-in fade-in-0 zoom-in-95">
          <Dialog.Title className="sr-only">Quick search</Dialog.Title>
          <Dialog.Description className="sr-only">Jump to a section or search orders</Dialog.Description>
          <div className="flex items-center gap-2 border-b border-edge-2 px-3">
            <Search className="h-4 w-4 text-content-faint" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((a) => Math.min(results.length - 1, a + 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => Math.max(0, a - 1));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  run(active);
                }
              }}
              placeholder="Go to a section, or type an order id, code or phone…"
              className="h-11 flex-1 bg-transparent text-sm text-content placeholder:text-content-faint outline-none"
            />
          </div>
          <ul className="max-h-[50vh] overflow-y-auto p-1.5">
            {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-content-muted">No matches</li>}
            {results.map((r, i) => (
              <li key={r.key}>
                <button
                  type="button"
                  onMouseEnter={() => setActive(i)}
                  onClick={() => run(i)}
                  className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm", i === active ? "bg-surface-3 text-content" : "text-content-secondary")}
                >
                  <r.icon className="h-4 w-4 text-content-muted" />
                  <span className="flex-1 truncate">{r.label}</span>
                  <span className="text-xs text-content-faint">{r.hint}</span>
                </button>
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SectionFallback() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-7 w-48" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

function Shell({ logout }: { logout: () => Promise<void> }) {
  const [mobileNav, setMobileNav] = useState(false);
  const [search, setSearch] = useState(false);
  const location = useLocation();

  // No session replay of the console (its events are also dropped in lib/posthog.ts).
  useEffect(() => {
    posthog.stopSessionRecording?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setSearch(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    document.title = `${ALL_SECTIONS.find((s) => (s.path ? location.pathname.startsWith(`/admin/${s.path}`) : location.pathname.replace(/\/$/, "") === "/admin"))?.label || "Admin"} · Sosika Admin`;
  }, [location.pathname]);

  return (
    <div className="min-h-screen bg-ground font-sans text-content antialiased">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-edge-2 bg-elevated lg:flex">
        <div className="flex h-14 items-center border-b border-edge-2 px-3">
          <Wordmark />
        </div>
        <div className="px-3 pt-3">
          <button
            type="button"
            onClick={() => setSearch(true)}
            className="flex w-full items-center gap-2 rounded-lg border border-edge-2 bg-surface-1 px-2.5 py-1.5 text-[13px] text-content-muted hover:text-content"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="flex-1 text-left">Search</span>
            <kbd className="rounded border border-edge-2 px-1 font-sans text-[11px] text-content-faint">⌘K</kbd>
          </button>
        </div>
        <SidebarNav />
        <SidebarFooter logout={logout} />
      </aside>

      {/* Mobile top bar + drawer */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-edge-2 bg-chrome px-4 backdrop-blur lg:hidden">
        <button type="button" onClick={() => setMobileNav(true)} className="-ml-1.5 rounded-md p-1.5 text-content-tertiary hover:bg-surface-2" aria-label="Open menu">
          <Menu className="h-5 w-5" />
        </button>
        <Wordmark />
        <button type="button" onClick={() => setSearch(true)} className="-mr-1.5 rounded-md p-1.5 text-content-tertiary hover:bg-surface-2" aria-label="Search">
          <Search className="h-5 w-5" />
        </button>
      </header>
      <Dialog.Root open={mobileNav} onOpenChange={setMobileNav}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-scrim lg:hidden" />
          <Dialog.Content className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-edge-2 bg-elevated outline-none animate-in slide-in-from-left lg:hidden">
            <Dialog.Title className="sr-only">Menu</Dialog.Title>
            <Dialog.Description className="sr-only">Admin sections</Dialog.Description>
            <div className="flex h-14 items-center justify-between border-b border-edge-2 px-3">
              <Wordmark />
              <Dialog.Close className="rounded-md p-1.5 text-content-muted hover:bg-surface-2" aria-label="Close menu">
                <X className="h-4 w-4" />
              </Dialog.Close>
            </div>
            <SidebarNav onNavigate={() => setMobileNav(false)} />
            <SidebarFooter logout={logout} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <main className="lg:pl-60">
        <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Suspense fallback={<SectionFallback />}>
            <Routes>
              {ALL_SECTIONS.map((s) => (
                <Route key={s.path} path={s.path || undefined} index={!s.path} element={<s.component />} />
              ))}
              <Route path="*" element={<EmptyState title="There's no page here" description="Pick a section from the menu." />} />
            </Routes>
          </Suspense>
        </div>
      </main>

      <QuickSearch open={search} onOpenChange={setSearch} />
    </div>
  );
}

export default function AdminApp() {
  return (
    <AdminAuthGuard>
      {({ logout }) => (
        <AdminFeedback>
          <Shell logout={logout} />
        </AdminFeedback>
      )}
    </AdminAuthGuard>
  );
}
