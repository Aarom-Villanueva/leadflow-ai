"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Avatar } from "@/components/ui/avatar";
import { IconButton } from "@/components/ui/button";
import { AdminIcon, ChevronDownIcon, CloseIcon, DashboardIcon, FollowupsIcon, HomeIcon, LeadsIcon, MenuIcon, PipelineIcon, StagesIcon, SwitchIcon } from "@/components/ui/icons";
import { NavLink } from "@/components/ui/nav-link";
import { RoleBadge, type OrgRole } from "@/components/ui/role-badge";
import { LogoutButton } from "@/modules/identity/logout-button";

export interface ShellOrganization { id: string; name: string; role: OrgRole; timezone: string }
export interface ShellUser { name: string; email: string }

/** Entries mirror real server capabilities: stages and administration are owner/admin only (capabilities() and the stage routes). */
function Navigation({ org }: { org: ShellOrganization }) {
  const root = `/app/${org.id}`, manager = org.role !== "sales";
  return <>
    <NavLink href={root} exact icon={<HomeIcon />}>Inicio</NavLink>
    <NavLink href={`${root}/dashboard`} icon={<DashboardIcon />}>Dashboard</NavLink>
    <NavLink href={`${root}/leads`} icon={<LeadsIcon />}>Prospectos</NavLink>
    <NavLink href={`${root}/pipeline`} icon={<PipelineIcon />}>Pipeline</NavLink>
    <NavLink href={`${root}/followups`} icon={<FollowupsIcon />}>Seguimientos</NavLink>
    {manager && <>
      <p className="mt-5 px-3 pb-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">Configuración</p>
      <NavLink href={`${root}/stages`} icon={<StagesIcon />}>Etapas</NavLink>
      <NavLink href={`${root}/administration`} icon={<AdminIcon />}>Administración</NavLink>
    </>}
  </>;
}

function Brand() {
  return <span className="flex items-center gap-2.5"><span aria-hidden="true" className="flex size-8 items-center justify-center rounded-lg bg-[var(--accent)] text-sm font-bold text-[#0b1418]">L</span><span className="text-[0.9375rem] font-semibold">LeadFlow <span className="text-[var(--accent)]">AI</span></span></span>;
}

function OrganizationBlock({ org }: { org: ShellOrganization }) {
  return <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-raised)] p-3">
    <p className="text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">Organización</p>
    <p className="mt-1 break-words text-[0.9375rem] font-semibold">{org.name}</p>
    <p className="mt-1 text-[0.75rem] text-[var(--text-tertiary)]">{org.timezone}</p>
    <Link href="/organizations" className="mt-3 flex min-h-9 items-center gap-2 rounded-[var(--radius-sm)] text-[0.8125rem] text-[var(--accent)] underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"><SwitchIcon className="size-4" />Cambiar organización</Link>
  </div>;
}

function AccountMenu({ user, org }: { user: ShellUser; org: ShellOrganization }) {
  const ref = useRef<HTMLDetailsElement>(null), pathname = usePathname(), [open, setOpen] = useState(false);
  // Closes on navigation and on Escape, returning focus to the summary. The panel is only rendered while open.
  useEffect(() => { if (ref.current) ref.current.open = false; }, [pathname]);
  return <details ref={ref} className="relative" onToggle={event => setOpen(event.currentTarget.open)} onKeyDown={event => { if (event.key === "Escape" && ref.current?.open) { ref.current.open = false; ref.current.querySelector("summary")?.focus(); } }}>
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[var(--radius-md)] px-2 hover:bg-[var(--surface-raised)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] [&::-webkit-details-marker]:hidden">
      <Avatar name={user.name} size="sm" /><span className="sr-only">Cuenta de </span><span className="sr-only max-w-[14rem] truncate text-[0.8125rem] font-medium md:not-sr-only">{user.name}</span><ChevronDownIcon className="size-4 text-[var(--text-tertiary)]" />
    </summary>
    {open && <div className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface-raised)] p-4 shadow-xl">
      <p className="text-[0.6875rem] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">Sesión iniciada como</p>
      <p className="mt-1 break-words font-semibold">{user.name}</p>
      <p className="break-all text-[0.8125rem] text-[var(--text-secondary)]">{user.email}</p>
      <div className="mt-3 border-t border-[var(--border)] pt-3 text-[0.8125rem]"><p className="text-[var(--text-secondary)]">En <span className="font-semibold text-[var(--text-primary)]">{org.name}</span></p><div className="mt-2"><RoleBadge role={org.role} /></div></div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3"><Link href="/organizations" className="text-[0.8125rem] text-[var(--accent)] underline-offset-4 hover:underline">Cambiar organización</Link><LogoutButton /></div>
    </div>}
  </details>;
}

/** The `lg` breakpoint of Tailwind 4 (64rem, not redefined in this project): from here the sidebar is shown and the drawer is `lg:hidden`. */
const DESKTOP = "(min-width: 64rem)";
function Drawer({ open, onClose, org }: { open: boolean; onClose: () => void; org: ShellOrganization }) {
  const ref = useRef<HTMLDialogElement>(null), trigger = useRef<Element | null>(null), toDesktop = useRef(false), pathname = usePathname();
  useEffect(() => { const dialog = ref.current; if (!dialog) return; if (open && !dialog.open) { trigger.current = document.activeElement; dialog.showModal(); } else if (!open && dialog.open) dialog.close(); }, [open]);
  useEffect(() => { ref.current?.close(); }, [pathname]);
  // A modal dialog hidden by `lg:hidden` would stay open and keep the whole page inert: close it for real when the desktop layout appears.
  // The `close` event then syncs React state as in every other close.
  useEffect(() => {
    const desktop = window.matchMedia(DESKTOP);
    const sync = () => { const dialog = ref.current; if (desktop.matches && dialog?.open) { toDesktop.current = true; dialog.close(); } };
    sync(); desktop.addEventListener("change", sync);
    return () => desktop.removeEventListener("change", sync);
  }, []);
  function restoreFocus() {
    if (!toDesktop.current) { if (trigger.current instanceof HTMLElement) trigger.current.focus(); return; }
    // The menu button is hidden on desktop: focus the current section in the visible sidebar, or the main content.
    toDesktop.current = false;
    (document.querySelector<HTMLElement>('#desktop-navigation [aria-current="page"]') ?? document.getElementById("main"))?.focus();
  }
  return <dialog ref={ref} aria-label="Menú de navegación" className="m-0 h-full max-h-none w-80 max-w-[88vw] overflow-y-auto border-r border-[var(--border-strong)] bg-[var(--surface)] p-0 text-[var(--text-primary)] backdrop:bg-black/60 lg:hidden" style={{ insetInlineStart: 0, insetBlockStart: 0 }}
    onClose={() => { onClose(); restoreFocus(); }} onCancel={event => { event.preventDefault(); ref.current?.close(); }}>
    {open && <><div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3"><Brand /><IconButton label="Cerrar menú" onClick={() => ref.current?.close()}><CloseIcon /></IconButton></div>
    <div className="space-y-4 p-4"><OrganizationBlock org={org} /><nav aria-label="Navegación principal" className="flex flex-col gap-1"><Navigation org={org} /></nav></div></>}
  </dialog>;
}

/** Shared frame for every functional workspace screen: where you are, in which organization, with which role and account. */
export function WorkspaceShell({ org, user, section, children }: { org: ShellOrganization; user: ShellUser; section: string; children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  return <div className="min-h-screen lg:flex">
    <aside className="hidden w-64 shrink-0 border-r border-[var(--border)] bg-[var(--surface)] lg:block">
      <div className="sticky top-0 flex h-screen flex-col gap-5 overflow-y-auto p-4">
        <Link href="/organizations" className="rounded px-1 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"><Brand /></Link>
        <OrganizationBlock org={org} />
        <nav id="desktop-navigation" aria-label="Navegación principal" className="flex flex-col gap-1"><Navigation org={org} /></nav>
      </div>
    </aside>
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="sticky top-0 z-20 flex min-h-16 items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)]/95 px-4 backdrop-blur sm:px-6 lg:px-8">
        <IconButton label="Abrir menú de navegación" className="lg:hidden" onClick={() => setDrawer(true)}><MenuIcon /></IconButton>
        <p className="min-w-0 flex-1 truncate text-[0.8125rem] text-[var(--text-secondary)]"><span className="font-medium text-[var(--text-primary)] lg:hidden">{org.name}<span aria-hidden="true"> · </span></span>{section}</p>
        <span title="Tu rol en esta organización"><RoleBadge role={org.role} /></span>
        <AccountMenu user={user} org={org} />
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 focus:outline-none sm:px-6 lg:px-8 lg:py-8">{children}</main>
    </div>
    <Drawer open={drawer} onClose={() => setDrawer(false)} org={org} />
  </div>;
}

/** Page title with its explanation and main actions, used by every workspace screen. */
export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div className="min-w-0 max-w-3xl"><h1 className="text-[1.75rem] font-semibold tracking-tight sm:text-[2rem]">{title}</h1>{description && <p className="mt-1.5 text-[0.9375rem] text-[var(--text-secondary)]">{description}</p>}</div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>;
}
