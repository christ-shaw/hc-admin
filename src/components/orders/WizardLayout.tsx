import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Check } from 'lucide-react';

const steps = ['基础信息', '订单属性', '货品信息', '收件人信息', '备注 & 附件', '确认预览'];

export function WizardLayout({ step, onBack, summary, children }: {
  step: number; onBack: (step: number) => void; summary?: [string, ReactNode][]; children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = body.current;
    if (!container) return;
    container.scrollTop = 0;
    const dialog = container.closest('.t-dialog__body');
    if (dialog) dialog.scrollTop = 0;
    const target = step === 1 ? container.querySelector<HTMLInputElement>('input[aria-required=true]') : container;
    target?.focus({ preventScroll: true });
  }, [step]);
  const fields = <div className="wizard-body" ref={body} tabIndex={-1} aria-label={steps[step - 1]}>{children}</div>;

  if (!summary) {
    return <div className="order-create-wizard">
      <ol className="order-create-steps" aria-label="订单步骤">
        {steps.map((name, index) => (
          <li key={name} aria-current={index + 1 === step ? 'step' : undefined}
            className={index + 1 < step ? 'is-complete' : undefined}>
            <span>{index + 1 < step ? <Check size={16} /> : index + 1}</span>
            {name}
          </li>
        ))}
      </ol>
      {fields}
    </div>;
  }

  return <div className="order-wizard">
    <nav aria-label="订单步骤">
      {steps.map((name, index) =>
        <button key={name} type="button" disabled={index + 1 >= step} aria-current={index + 1 === step ? 'step' : undefined}
          onClick={() => onBack(index + 1)}>
          <span>{index + 1 < step ? <Check size={14} /> : index + 1}</span>{name}
        </button>)}
    </nav>
    {fields}
    <aside>
      <h3>订单摘要</h3>
      <dl>{summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === '' || value == null ? '—' : value}</dd></div>)}</dl>
    </aside>
  </div>;
}

export interface FieldIssue { field: string; message: string }
export function FieldError({ issue }: { issue: FieldIssue }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const id = useId();
  useEffect(() => {
    const field = ref.current?.parentElement;
    const input = field?.querySelector<HTMLElement>('input:not(:disabled):not([type=hidden]), textarea:not(:disabled)')
      ?? field?.querySelector<HTMLElement>('button:not(:disabled)');
    if (!input) return;
    const previous = input.getAttribute('aria-describedby');
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', [previous, id].filter(Boolean).join(' '));
    input.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
    return () => {
      input.removeAttribute('aria-invalid');
      if (previous) input.setAttribute('aria-describedby', previous);
      else input.removeAttribute('aria-describedby');
    };
  }, [id, issue]);
  return <p className="field-issue" role="alert" id={id} ref={ref}>{issue.message}</p>;
}
