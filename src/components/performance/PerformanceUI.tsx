import { useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { Modal, ModalBody, ModalFooter } from '../common/Modal';
import { ModalHeader, Toggle } from '../common/ui';
import { quietFocus, tuningSwitch, valueBadge } from './performanceStyles';
import { usePerformanceToast } from './usePerformanceToast';

export function ExactConfigToggle({ checked, disabled, onChange }: {
  checked: boolean; disabled?: boolean; onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-performance-exact="">
      <Toggle checked={checked} disabled={disabled} onChange={onChange} className={tuningSwitch}
        label={t('performance.shield.label')} description={t('performance.shield.description')} />
    </div>
  );
}

export function PerformanceDialog({ title, subtitle, children, footer, onClose, busy, size = 'md', name }: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  size?: 'md' | 'lg';
  name: string;
}) {
  const id = useId();
  const { dismiss } = usePerformanceToast();
  useLayoutEffect(dismiss, [dismiss]);
  return (
    <Modal onClose={onClose} labelledBy={id} dismissable={!busy}
      size={size === 'lg' ? 'none' : 'md'} panelClassName={size === 'lg' ? 'max-w-xl' : undefined}>
      <ModalHeader title={title} titleId={id} subtitle={subtitle} onClose={onClose} closeDisabled={busy}
        className="gap-2! border-b border-border/70 pb-3.5 tabular-nums" />
      <ModalBody className="text-sm text-text-secondary tabular-nums">
        <div className="space-y-3.5" data-performance-dialog={name}>{children}</div>
      </ModalBody>
      {footer && <ModalFooter className="flex-wrap bg-shade/20">{footer}</ModalFooter>}
    </Modal>
  );
}

export function ValueRow({ label, children, code }: {
  label: ReactNode;
  children: ReactNode;
  code?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-3.5 py-2 text-xs">
      <dt className="min-w-0 wrap-anywhere text-text-secondary">{label}</dt>
      <dd className={`${valueBadge} min-w-0 max-w-3/5 text-right wrap-anywhere`}>
        {code ? <code className="font-mono">{children}</code> : children}
      </dd>
    </div>
  );
}

export function Disclosure({ title, children, initial = false, meta, quiet = false }: {
  title: ReactNode;
  children: ReactNode;
  initial?: boolean;
  meta?: ReactNode;
  quiet?: boolean;
}) {
  const [open, setOpen] = useState(initial);
  const id = useId();
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className={`${quietFocus} flex w-full cursor-pointer items-center gap-2 py-3 text-left hover:bg-hl/5 focus-visible:ring-inset ${quiet
          ? 'text-xs text-text-secondary hover:text-text-primary' : 'text-sm font-medium text-text-primary'}`}>
        <ChevronDown aria-hidden className={`size-4 shrink-0 text-text-secondary ${open ? '' : '-rotate-90'}`} />
        <span className="min-w-0 flex-1">{title}</span>{' '}
        {meta != null && <span className="text-xs text-text-secondary tabular-nums">{meta}</span>}
      </button>
      <div id={id} hidden={!open}>
        {open && <div className="space-y-2 pb-3 text-xs text-text-secondary">{children}</div>}
      </div>
    </div>
  );
}

export function Attention({ children, actions, warning, name, className = '' }: {
  children: ReactNode;
  actions?: ReactNode;
  warning?: boolean;
  name?: string;
  className?: string;
}) {
  return (
    <div data-attention={name} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-sm border px-4 py-3 text-sm text-text-primary ${
      warning ? 'border-state-warning/35 bg-state-warning/5' : 'border-border bg-bg-secondary'
    } ${className}`}>
      <div className="min-w-0 flex-1 basis-64">{children}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
