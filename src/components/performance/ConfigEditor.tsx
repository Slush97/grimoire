import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listEditorCandidates, openPerformanceConfigFile, showOpenDialog } from '../../lib/api';
import { performanceScope, queuePerformanceWrite } from '../../lib/performanceWrites';
import { useAppStore } from '../../stores/appStore';
import type { EditorCandidate } from '../../types/electron';
import { DropdownSelect } from '../common/forms';
import { Button } from '../common/ui';

export default function ConfigEditor({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const [candidates, setCandidates] = useState<EditorCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = useAppStore(s => s.settings?.externalEditorPath) ?? '';
  const scope = performanceScope();
  useEffect(() => {
    let cancelled = false;
    void listEditorCandidates().then(items => {
      if (!cancelled) setCandidates(items);
    }).catch(() => { /* System default and Browse remain available. */ });
    return () => { cancelled = true; };
  }, []);

  const options = [
    { value: '', label: t('settings.language.systemDefault') },
    ...candidates.map(item => ({ value: item.path, label: item.name })),
  ];
  if (selected && !candidates.some(item => item.path === selected)) {
    options.push({ value: selected, label: selected.split(/[\\/]/).pop() || selected });
  }
  const choose = (path: string) => queuePerformanceWrite(scope, async () => {
    const { settings, saveSettings } = useAppStore.getState();
    if (settings) await saveSettings({ ...settings, externalEditorPath: path || null });
  });
  const browse = async () => {
    const path = await showOpenDialog({
      title: t('performance.editor.chooseTitle'),
      filters: navigator.platform.startsWith('Win')
        ? [{ name: t('common.fileTypes.applications'), extensions: ['exe'] }] : undefined,
    });
    if (path) await choose(path);
  };
  const run = async (fn: () => Promise<unknown>) => {
    setFailed(false);
    setBusy(true);
    try { await fn(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 px-5 pb-4" data-performance-editor="">
      <span className="text-xs text-text-secondary">{t('performance.editor.title')}</span>
      <div className="w-52 min-w-0 max-w-full" title={selected}>
        <DropdownSelect size="sm" ariaLabel={t('performance.editor.title')} value={selected} options={options}
          disabled={disabled || busy} onChange={path => void run(() => choose(path))} />
      </div>
      <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => void run(browse)}>
        {t('performance.editor.browse')}
      </Button>
      <Button size="sm" variant="secondary" disabled={disabled || busy}
        onClick={() => void run(() => queuePerformanceWrite(scope, openPerformanceConfigFile))}>
        {t('performance.editFile')}
      </Button>
      {failed && <p role="alert" className="text-xs text-state-danger">{t('performance.error.editor')}</p>}
    </div>
  );
}
