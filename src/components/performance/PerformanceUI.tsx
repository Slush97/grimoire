import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { Modal, ModalBody, ModalFooter, type ModalSize } from '../common/Modal';
import { ModalHeader, Toggle } from '../common/ui';
import { quietFocus, tuningSwitch } from './performanceStyles';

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

export function PerformanceDialog({ title, children, footer, onClose, busy, size = 'lg', name }: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  busy?: boolean;
  size?: ModalSize;
  name: string;
}) {
  const id = useId();
  return (
    <Modal onClose={onClose} labelledBy={id} size={size} dismissable={!busy}>
      <ModalHeader title={title} titleId={id} onClose={onClose} closeDisabled={busy} />
      <ModalBody className="space-y-4 text-sm text-text-secondary">
        <div className="space-y-4" data-performance-dialog={name}>{children}</div>
      </ModalBody>
      {footer && <ModalFooter className="flex-wrap bg-shade/15">{footer}</ModalFooter>}
    </Modal>
  );
}

export function Disclosure({ title, children, initial = false, meta }: {
  title: ReactNode;
  children: ReactNode;
  initial?: boolean;
  meta?: ReactNode;
}) {
  const [open, setOpen] = useState(initial);
  const id = useId();
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className={`${quietFocus} flex w-full cursor-pointer items-center gap-2 py-3 text-left text-sm font-medium text-text-primary hover:bg-hl/5`}>
        <ChevronDown aria-hidden className={`size-4 shrink-0 text-text-secondary ${open ? '' : '-rotate-90'}`} />
        <span className="min-w-0 flex-1">{title}</span>{' '}
        {meta != null && <span className="text-xs text-text-secondary tabular-nums">{meta}</span>}
      </button>
      <div id={id} hidden={!open}>
        {open && <div className="space-y-3 pb-3 text-xs text-text-secondary">{children}</div>}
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
