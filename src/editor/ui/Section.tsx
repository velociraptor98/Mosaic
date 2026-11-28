import { useState, type ReactNode } from "react";

/** Open or closed, per section id, so it stays put as the selection changes. */
const remembered = new Map<string, boolean>();

/** A collapsible block of the Inspector. */
export function Section({
  id,
  title,
  aside,
  defaultOpen = true,
  children,
}: {
  id: string;
  title: ReactNode;
  aside?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => remembered.get(id) ?? defaultOpen);
  const toggle = () => {
    remembered.set(id, !open);
    setOpen(!open);
  };

  return (
    <section className="section">
      <div className="section-title">
        <button className="section-toggle" aria-expanded={open} onClick={toggle}>
          <span className="caret">{open ? "▾" : "▸"}</span>
          {title}
        </button>
        {aside}
      </div>
      {open && <div className="stack">{children}</div>}
    </section>
  );
}
