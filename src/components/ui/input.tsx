import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

const controlBase =
  "min-h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 " +
  "text-[0.9375rem] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] " +
  "aria-invalid:border-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={[controlBase, className].filter(Boolean).join(" ")} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={[controlBase, "min-h-24 py-2.5", className].filter(Boolean).join(" ")} {...props} />;
}

/** Chevron drawn inline as a data URI (allowed by `img-src 'self' data:`), so a select never reads as a text field. */
const chevron = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%23aab8b8' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 7.5 5 5 5-5'/%3E%3C/svg%3E\")";

export function Select({ className, children, style, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={[controlBase, "appearance-none bg-no-repeat pr-9", className].filter(Boolean).join(" ")} style={{ backgroundImage: chevron, backgroundPosition: "right 0.75rem center", backgroundSize: "1rem", ...style }} {...props}>
      {children}
    </select>
  );
}
