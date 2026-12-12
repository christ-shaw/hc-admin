import type { ReactNode } from 'react';

export function FilterCard({ children }: { children: ReactNode }) {
  return <section aria-label="筛选条件" className="glass-card order-filter-panel p-4">{children}</section>;
}

export function DataTableCard({ children, pagination }: { children: ReactNode; pagination: ReactNode }) {
  return (
    <section className="glass-card order-table min-w-0 overflow-hidden">
      <div className="min-w-0">{children}</div>
      <footer className="flex flex-wrap items-center justify-center gap-2 border-t border-line px-3 py-2.5">
        {pagination}
      </footer>
    </section>
  );
}
