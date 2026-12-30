import { useState, type ReactNode } from 'react';

export function FilterCard({ children, onSearch, mobileCount, forceOpen }: {
  children: ReactNode; onSearch?: () => void; mobileCount?: number; forceOpen?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = mobileCount != null && !forceOpen;
  return <section aria-label="筛选条件" className="glass-card order-filter-panel p-4" onKeyDown={event => {
    if (!onSearch || event.key !== 'Enter' || event.repeat || event.defaultPrevented ||
        event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.closest('.t-select, .t-date-picker, [role=combobox]')) return;
    event.preventDefault();
    onSearch();
  }}>
    {collapsible && <button type="button" className="mobile-filter-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>{expanded ? '收起筛选' : '筛选'}{mobileCount ? '（' + mobileCount + '）' : ''}</button>}
    {collapsible ? <div className="mobile-filter-fields" data-expanded={expanded}>{children}</div> : children}
  </section>;
}

export function DataTableCard({ children, pagination, toolbar }: { children: ReactNode; pagination: ReactNode; toolbar?: ReactNode }) {
  return (
    <section className="glass-card order-table min-w-0 overflow-hidden">
      {toolbar && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">{toolbar}</div>}
      <div className="min-w-0">{children}</div>
      <footer className="pagination-footer flex flex-wrap items-center justify-center gap-2 border-t border-line px-3 py-2.5">
        {pagination}
      </footer>
    </section>
  );
}
