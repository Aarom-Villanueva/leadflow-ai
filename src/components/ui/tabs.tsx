"use client";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem {
  id: string;
  label: string;
  content: ReactNode;
}

/** Patrón ARIA Tabs (WAI-ARIA Authoring Practices): flechas izquierda/derecha mueven el foco y la selección entre pestañas. */
/**
 * `keepMounted` keeps every panel rendered and only hides the inactive ones (`hidden`), so drafts, focus targets and in-flight work inside a
 * panel survive switching tabs; by default inactive panels are not rendered, as in the /design preview.
 */
export function Tabs({ items, initialId, label = "Secciones", keepMounted = false }: { items: TabItem[]; initialId?: string; label?: string; keepMounted?: boolean }) {
  const baseId = useId();
  const [activeId, setActiveId] = useState(initialId ?? items[0]?.id);
  const activeIndex = Math.max(0, items.findIndex((item) => item.id === activeId));

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex = (activeIndex + direction + items.length) % items.length;
    const next = items[nextIndex];
    if (!next) return;
    setActiveId(next.id);
    document.getElementById(`${baseId}-tab-${next.id}`)?.focus();
  }

  return (
    <div>
      <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b border-[var(--border)]">
        {items.map((item) => {
          const selected = item.id === activeId;
          return (
            <button
              key={item.id}
              id={`${baseId}-tab-${item.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${item.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveId(item.id)}
              onKeyDown={handleKeyDown}
              className={[
                "min-h-11 shrink-0 rounded-t-[var(--radius-sm)] px-4 text-[0.875rem] font-medium transition",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]",
                selected
                  ? "border-b-2 border-[var(--accent)] text-[var(--text-primary)]"
                  : "border-b-2 border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          id={`${baseId}-panel-${item.id}`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${item.id}`}
          hidden={item.id !== activeId}
          tabIndex={0}
          className="pt-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          {keepMounted || item.id === activeId ? item.content : null}
        </div>
      ))}
    </div>
  );
}
