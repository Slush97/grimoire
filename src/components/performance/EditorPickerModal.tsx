import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppWindow, FolderOpen, MonitorCog } from 'lucide-react';
import { listEditorCandidates, showOpenDialog } from '../../lib/api';
import type { EditorCandidate } from '../../types/electron';
import { Button } from '../common/ui';
import { PerformanceDialog } from './PerformanceUI';
import { modalDescription, modalHeading, modalWell, quietFocus } from './performanceStyles';

interface Props {
  onClose: () => void;
  /** null = OS default app; a string = path to the chosen editor binary. */
  onChoose: (editorPath: string | null) => void;
}

// Picker for which application opens gameinfo.gi. Shown the first time the
// user clicks Edit File (and from the "change editor" link): the OS default
// for .gi is text/plain, which often resolves to a word processor, so users
// pick a real editor once and Grimoire remembers it.
export default function EditorPickerModal({ onClose, onChoose }: Props) {
  const { t } = useTranslation();
  const [candidates, setCandidates] = useState<EditorCandidate[]>([]);

  useEffect(() => {
    let cancelled = false;
    listEditorCandidates()
      .then((found) => {
        if (!cancelled) setCandidates(found);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const browse = async () => {
    const path = await showOpenDialog({
      title: t('performance.editor.chooseTitle'),
      filters: navigator.platform.startsWith('Win')
        ? [{ name: t('common.fileTypes.applications'), extensions: ['exe'] }]
        : undefined,
    });
    if (path) onChoose(path);
  };

  const rowClass = `${quietFocus} flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-hl/5 focus-visible:ring-inset`;

  return (
    <PerformanceDialog name="editor" title={t('performance.editor.title')} subtitle={t('performance.editor.description')}
      onClose={onClose} footer={<Button variant="ghost" onClick={onClose}>{t('common.actions.cancel')}</Button>}>
      <div className={`${modalWell} divide-y divide-border/60`}>
        <button type="button" className={rowClass} onClick={() => onChoose(null)}>
          <MonitorCog className="w-4 h-4 text-text-secondary shrink-0" aria-hidden="true" />
          <span className="min-w-0">
            <span className={`block ${modalHeading}`}>{t('settings.language.systemDefault')}</span>
            <span className={`block ${modalDescription}`}>
              {t('performance.editor.systemDefaultHint')}
            </span>
          </span>
        </button>
        {candidates.map((candidate) => (
          <button
            key={candidate.path}
            type="button"
            className={rowClass}
            onClick={() => onChoose(candidate.path)}
          >
            <AppWindow className="w-4 h-4 text-text-secondary shrink-0" aria-hidden="true" />
            <span className="min-w-0">
              <span className={`block wrap-anywhere ${modalHeading}`}>{candidate.name}</span>
              <span className="block truncate font-mono text-2xs text-text-secondary" title={candidate.path}>{candidate.path}</span>
            </span>
          </button>
        ))}
        <button type="button" className={rowClass} onClick={() => void browse()}>
          <FolderOpen className="w-4 h-4 text-text-secondary shrink-0" aria-hidden="true" />
          <span className={modalHeading}>{t('performance.editor.browse')}</span>
        </button>
      </div>
    </PerformanceDialog>
  );
}
