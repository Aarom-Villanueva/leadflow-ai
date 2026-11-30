import type { ReactNode } from "react";
import "../design/tokens.css";

/** Access, recovery, invitation and organization choice share the workspace identity: brand mark, surface cards and tokens. */
export default function IdentityLayout({ children }: { children: ReactNode }) {
  return <div className="lf-design-root"><main id="main" tabIndex={-1} className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4 py-10 focus:outline-none sm:px-6">
    <div className="mb-8 flex items-center gap-2.5"><span aria-hidden="true" className="flex size-9 items-center justify-center rounded-lg bg-[var(--accent)] font-bold text-[#0b1418]">L</span><span className="text-xl font-semibold">LeadFlow <span className="text-[var(--accent)]">AI</span></span></div>
    {children}
    <p className="mt-10 text-center text-xs text-[var(--text-tertiary)]">Instalación de desarrollo local. Los correos de verificación y recuperación se depositan en un buzón local de pruebas.</p>
  </main></div>;
}
