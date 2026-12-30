import { useState, useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { FolderOpen, Wrench, Check, X, ArrowRight, Loader2, Terminal } from 'lucide-react';
import { Button, Badge, Toggle } from './common/ui';
import { Modal } from './common/Modal';
import {
    validateDeadlockPath,
    showOpenDialog,
    getGameinfoStatus,
    fixGameinfo,
    getSettings,
    setSettings,
} from '../lib/api';
import { useAppStore } from '../stores/appStore';

const PRIVACY_PAGE_URL = 'https://grimoiremods.com/docs/privacy';

interface WelcomeModalProps {
    onComplete: () => void;
}

export default function WelcomeModal({ onComplete }: WelcomeModalProps) {
    const { t } = useTranslation();
    const { detectDeadlock } = useAppStore();
    const [localPath, setLocalPath] = useState<string | null>(null);
    const [isValidPath, setIsValidPath] = useState<boolean | null>(null);
    const [isDetecting, setIsDetecting] = useState(true); // Start detecting immediately
    const [gameinfoStatus, setGameinfoStatus] = useState<string | null>(null);
    const [gameinfoConfigured, setGameinfoConfigured] = useState<boolean | null>(null);
    const [isFixingGameinfo, setIsFixingGameinfo] = useState(false);
    const [detectFailed, setDetectFailed] = useState(false);

    // Autoexec state
    const [autoexecStatus, setAutoexecStatus] = useState<{
        exists: boolean;
        path: string | null;
    } | null>(null);
    const [isCreatingAutoexec, setIsCreatingAutoexec] = useState(false);

    // The launch update check waits for this screen, so the choice comes first.
    const [autoCheckUpdates, setAutoCheckUpdates] = useState(true);
    const [installSource, setInstallSource] = useState<string | null>(null);

    useEffect(() => {
        window.electronAPI.updater.getInstallSource().then(setInstallSource).catch(() => {});
        getSettings().then((settings) => setAutoCheckUpdates(settings.autoCheckAppUpdates)).catch(() => {});
    }, []);

    // Auto-detect on mount
    useEffect(() => {
        const runAutoDetect = async () => {
            setIsDetecting(true);
            try {
                const detected = await detectDeadlock();
                if (detected) {
                    setLocalPath(detected);
                    setIsValidPath(true);
                    // Save immediately
                    await setSettings({ deadlockPath: detected });
                } else {
                    setIsValidPath(false);
                    setDetectFailed(true);
                }
            } finally {
                setIsDetecting(false);
            }
        };

        runAutoDetect();
    }, [detectDeadlock]);

    // Check gameinfo and autoexec status when path changes
    useEffect(() => {
        if (!localPath || !isValidPath) {
            setGameinfoStatus(null);
            setGameinfoConfigured(null);
            setAutoexecStatus(null);
            return;
        }

        const checkStatus = async () => {
            try {
                // Check gameinfo
                const gameinfoResult = await getGameinfoStatus();
                setGameinfoStatus(gameinfoResult.message);
                setGameinfoConfigured(gameinfoResult.configured);

                // Check autoexec
                const autoexecResult = await window.electronAPI.getAutoexecStatus(localPath);
                setAutoexecStatus(autoexecResult);
            } catch (err) {
                setGameinfoStatus(String(err));
                setGameinfoConfigured(false);
            }
        };

        checkStatus();
    }, [localPath, isValidPath]);

    const handleBrowse = async () => {
        const selected = await showOpenDialog({
            directory: true,
            title: t('welcome.selectFolderTitle'),
        });

        if (selected) {
            setLocalPath(selected);
            const valid = await validateDeadlockPath(selected);
            setIsValidPath(valid);

            if (valid) {
                await setSettings({ deadlockPath: selected });
                setDetectFailed(false);
            } else {
                setDetectFailed(true);
            }
        }
    };

    const handleFixGameinfo = async () => {
        setIsFixingGameinfo(true);
        try {
            const result = await fixGameinfo();
            setGameinfoStatus(result.message);
            setGameinfoConfigured(result.configured);
        } catch (err) {
            setGameinfoStatus(String(err));
            setGameinfoConfigured(false);
        } finally {
            setIsFixingGameinfo(false);
        }
    };

    const handleCreateAutoexec = async () => {
        if (!localPath) return;
        setIsCreatingAutoexec(true);
        try {
            await window.electronAPI.createAutoexec(localPath);
            const newStatus = await window.electronAPI.getAutoexecStatus(localPath);
            setAutoexecStatus(newStatus);
        } catch (err) {
            console.error('Failed to create autoexec:', err);
        } finally {
            setIsCreatingAutoexec(false);
        }
    };

    const handleAutoCheckUpdates = async (checked: boolean) => {
        setAutoCheckUpdates(checked);
        await setSettings({ autoCheckAppUpdates: checked });
    };

    const canProceed = isValidPath && gameinfoConfigured;

    return (
        <Modal
            onClose={() => {}}
            dismissable={false}
            labelledBy="welcome-modal-title"
            size="none"
            panelClassName="max-w-xl"
        >
                {/* Header */}
                <div className="p-6 pb-4 text-center">
                    <h1
                        id="welcome-modal-title"
                        className="text-3xl text-accent mb-1"
                        style={{ fontFamily: "'IM Fell English', serif" }}
                    >
                        {t('welcome.title')}
                    </h1>
                    <p className="text-sm text-text-secondary">
                        {t('welcome.subtitle')}
                    </p>
                </div>

                {/* Content */}
                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
                    {/* Step 1: Game Path */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <h3 className="font-medium flex items-center gap-2">
                                <span className="w-5 h-5 rounded-full bg-accent/20 text-accent text-xs flex items-center justify-center font-bold">1</span>
                                {t('welcome.steps.location')}
                            </h3>
                            {isDetecting && (
                                <Badge variant="neutral"><Loader2 className="w-3 h-3 mr-1 animate-spin" />{t('welcome.status.detecting')}</Badge>
                            )}
                            {!isDetecting && isValidPath === true && (
                                <Badge variant="success"><Check className="w-3 h-3 mr-1" />{t('welcome.status.detected')}</Badge>
                            )}
                            {!isDetecting && isValidPath === false && (
                                <Badge variant="error"><X className="w-3 h-3 mr-1" />{t('welcome.status.notFound')}</Badge>
                            )}
                        </div>

                        {localPath && isValidPath && (
                            <div className="text-xs font-mono bg-shade/30 p-2 rounded text-text-secondary break-all ml-7">
                                {localPath}
                            </div>
                        )}

                        {/* Help text when auto-detect fails */}
                        {detectFailed && !isDetecting && (
                            <div className="ml-7 p-3 bg-state-warning/10 border border-state-warning/20 rounded-lg">
                                <p className="text-xs text-state-warning mb-2">
                                    {t('welcome.autoDetectFailed')}
                                </p>
                                <code className="block text-xs text-text-secondary font-mono mb-2">
                                    {t('welcome.steamPathExample')}
                                </code>
                                <Button
                                    onClick={handleBrowse}
                                    variant="secondary"
                                    size="sm"
                                    icon={FolderOpen}
                                >
                                    {t('common.actions.browse')}
                                </Button>
                            </div>
                        )}
                    </div>

                    {/* Step 2: Gameinfo Configuration */}
                    <div className={`space-y-2 transition-opacity ${isValidPath ? 'opacity-100' : 'opacity-40 pointer-events-none'}`}>
                        <div className="flex items-center justify-between">
                            <h3 className="font-medium flex items-center gap-2">
                                <span className="w-5 h-5 rounded-full bg-accent/20 text-accent text-xs flex items-center justify-center font-bold">2</span>
                                {t('welcome.steps.gameFiles')}
                            </h3>
                            {gameinfoConfigured === true && (
                                <Badge variant="success"><Check className="w-3 h-3 mr-1" />{t('servers.connect.status.ready')}</Badge>
                            )}
                            {gameinfoConfigured === false && (
                                <Badge variant="warning">{t('welcome.status.needsSetup')}</Badge>
                            )}
                            {gameinfoConfigured === null && isValidPath && (
                                <Badge variant="neutral"><Loader2 className="w-3 h-3 mr-1 animate-spin" />{t('common.status.checking')}</Badge>
                            )}
                        </div>

                        {gameinfoConfigured === false && (
                            <div className="ml-7 flex items-center gap-3">
                                <p className="text-xs text-text-secondary flex-1">
                                    {t('welcome.gameinfoNeedsConfig')}
                                </p>
                                <Button
                                    onClick={handleFixGameinfo}
                                    disabled={isFixingGameinfo}
                                    isLoading={isFixingGameinfo}
                                    size="sm"
                                    icon={Wrench}
                                >
                                    {t('welcome.actions.fix')}
                                </Button>
                            </div>
                        )}

                        {gameinfoConfigured === true && (
                            <p className="ml-7 text-xs text-state-success">
                                {gameinfoStatus}
                            </p>
                        )}
                    </div>

                    {/* Step 3: Autoexec (optional info) */}
                    <div className={`space-y-2 transition-opacity ${isValidPath && gameinfoConfigured ? 'opacity-100' : 'opacity-40 pointer-events-none'}`}>
                        <div className="flex items-center justify-between">
                            <h3 className="font-medium flex items-center gap-2">
                                <span className="w-5 h-5 rounded-full bg-accent/20 text-accent text-xs flex items-center justify-center font-bold">3</span>
                                {t('nav.autoexec')}
                            </h3>
                            {autoexecStatus?.exists && (
                                <Badge variant="success"><Check className="w-3 h-3 mr-1" />{t('welcome.status.found')}</Badge>
                            )}
                            {autoexecStatus && !autoexecStatus.exists && (
                                <Badge variant="neutral">{t('welcome.status.optional')}</Badge>
                            )}
                        </div>

                        <div className="ml-7">
                            {autoexecStatus?.exists ? (
                                <p className="text-xs text-text-secondary">
                                    {t('welcome.autoexecExists')}
                                </p>
                            ) : autoexecStatus ? (
                                <div className="flex items-center gap-3">
                                    <p className="text-xs text-text-secondary flex-1">
                                        {t('welcome.createAutoexecHint')}
                                    </p>
                                    <Button
                                        onClick={handleCreateAutoexec}
                                        disabled={isCreatingAutoexec}
                                        isLoading={isCreatingAutoexec}
                                        variant="secondary"
                                        size="sm"
                                        icon={Terminal}
                                    >
                                        {t('welcome.actions.create')}
                                    </Button>
                                </div>
                            ) : null}
                        </div>
                    </div>

                    <div className="space-y-3 border-t border-hl/5 pt-5">
                        <h3 className="font-medium">{t('welcome.privacy.title')}</h3>
                        <p className="text-xs text-text-secondary">
                            <Trans
                                i18nKey="welcome.privacy.body"
                                components={{
                                    privacyLink: (
                                        <a
                                            href={PRIVACY_PAGE_URL}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="underline decoration-dotted underline-offset-2 transition-colors hover:text-accent"
                                        />
                                    ),
                                }}
                            />
                        </p>
                        {installSource !== null && installSource !== 'managed' && (
                            <Toggle
                                checked={autoCheckUpdates}
                                onChange={(checked) => void handleAutoCheckUpdates(checked)}
                                label={t('settings.updates.autoCheck')}
                                description={t('settings.updates.autoCheckDescription')}
                            />
                        )}
                    </div>
                </div>

                {/* Footer */}
                <div className="p-6 border-t border-hl/5 bg-bg-tertiary/30">
                    <Button
                        onClick={onComplete}
                        disabled={!canProceed}
                        icon={ArrowRight}
                        className="w-full justify-center"
                    >
                        {t('welcome.actions.getStarted')}
                    </Button>
                    <div className="flex justify-center mt-3">
                        <button
                            onClick={onComplete}
                            className="text-xs text-text-secondary hover:text-text-primary transition-colors"
                        >
                            {t('welcome.actions.skipForNow')}
                        </button>
                    </div>
                </div>
        </Modal>
    );
}
