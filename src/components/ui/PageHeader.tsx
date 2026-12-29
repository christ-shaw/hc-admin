import type { ReactNode } from 'react';

export function PageHeader({ title, summary, children }: { title: string; summary: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold text-ink">{title}</h1>
        <p className="mt-1 text-sm tabular-nums text-muted">{summary}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </header>
  );
}
