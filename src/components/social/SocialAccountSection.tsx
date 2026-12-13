import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Globe,
  LogOut,
  AlertTriangle,
  ShieldAlert,
  Trash2,
  X,
  ExternalLink,
  ShieldCheck,
  Link2,
  Unlink,
} from 'lucide-react';
import { Button, Badge } from '../common/ui';
import { ConfirmModal } from '../common/PageComponents';
import { useSocialStore } from '../../stores/socialStore';
import type { SocialAuthProvider } from '../../lib/api';
import { SteamIcon } from './SteamIcon';
import { DiscordIcon } from './DiscordIcon';

function KeyringNotice() {
  const { t } = useTranslation();
  return (
    <div
      className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-sm border border-state-warning/30 bg-state-warning/10 px-2.5 py-1.5 text-2xs leading-tight text-text-primary"
      title={t('social.account.safeStorageUnencrypted')}
    >
      <ShieldAlert className="h-3.5 w-3.5 flex-shrink-0 text-state-warning" />
      <span className="min-w-0">
        <span className="font-medium text-state-warning">{t('social.account.sessionOnlyPunctuated')}</span>{' '}
        <span className="text-text-secondary">{t('social.account.keyringUnavailable')}</span>
      </span>
    </div>
  );
}

const PROVIDER_META: Record<
  SocialAuthProvider,
  { labelKey: string; icon: typeof SteamIcon }
> = {
  steam: { labelKey: 'social.account.providerSteam', icon: SteamIcon },
  discord: { labelKey: 'social.account.providerDiscord', icon: DiscordIcon },
};

export default function SocialAccountSection() {
  const { t } = useTranslation();
  const {
    status,
    availableProviders,
    activeProvider,
    loading,
    error,
    hydrated,
    hydrate,
    loadProviders,
    login,
    linkProvider,
    unlinkProvider,
    cancelLogin,
    logout,
    deleteAccount,
    clearError,
  } = useSocialStore();
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const showKeyringNotice = hydrated && status.persistenceMode === 'session-only';
  const discordAvailable = availableProviders.includes('discord');

  useEffect(() => {
    void hydrate();
    void loadProviders();
  }, [hydrate, loadProviders]);

  const handleLogin = async (provider: SocialAuthProvider) => {
    try {
      await login(provider);
    } catch {
      // error state is set by the store; UI shows it below
    }
  };

  const handleLink = async (provider: SocialAuthProvider) => {
    try {
      await linkProvider(provider);
    } catch {
      // error state is set by the store
    }
  };

  const handleUnlink = async (provider: SocialAuthProvider) => {
    try {
      await unlinkProvider(provider);
    } catch {
      // error state is set by the store
    }
  };

  const handleDelete = async () => {
    setDeleteConfirmOpen(false);
    try {
      await deleteAccount();
    } catch {
      // error state set by the store
    }
  };

  // Older Workers without linked_providers only support Steam; treat an
  // authenticated session as Steam-linked so we don't offer "Link Steam".
  const linkedProviders: SocialAuthProvider[] =
    status.linkedProviders.length > 0
      ? status.linkedProviders
      : status.signedIn
        ? ['steam']
        : [];
  const providersToManage: SocialAuthProvider[] = Array.from(
    new Set<SocialAuthProvider>([
      ...(discordAvailable ? (['steam', 'discord'] as const) : (['steam'] as const)),
      ...linkedProviders,
    ])
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-text-secondary -mt-2">
        {t('social.account.signInPrompt')}
      </p>

      {error && (
        <div className="bg-state-danger/10 border border-state-danger/30 rounded-sm p-3 text-sm text-state-danger flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span className="break-words">{error}</span>
          </div>
          <button
            onClick={clearError}
            className="text-xs text-state-danger hover:underline shrink-0 cursor-pointer"
          >
            {t('common.actions.dismiss')}
          </button>
        </div>
      )}

      {status.signedIn && status.user ? (
        <div className="space-y-4">
          <div className="flex items-center gap-4">
            {status.user.avatar_url ? (
              <img
                src={status.user.avatar_url}
                alt=""
                className="w-12 h-12 rounded-full border border-hl/10"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="w-12 h-12 rounded-full bg-bg-tertiary border border-hl/10 flex items-center justify-center text-text-secondary">
                <Globe className="w-5 h-5" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-text-primary font-medium truncate" title={status.user.display_name}>
                {status.user.display_name}
              </div>
              <div className="text-xs text-text-secondary flex items-center gap-2 mt-0.5">
                <Badge variant="success">{t('social.account.signedIn')}</Badge>
                {status.persistenceMode === 'session-only' && (
                  <Badge variant="warning" className="font-normal">{t('social.account.sessionOnly')}</Badge>
                )}
              </div>
            </div>
          </div>

          {showKeyringNotice && <KeyringNotice />}

          {/* Connected identity providers */}
          <div className="space-y-2 pt-2 border-t border-hl/5">
            <div className="text-xs font-medium text-text-secondary">
              {t('social.account.connectedAccounts')}
            </div>
            <div className="divide-y divide-hl/5 rounded-sm border border-hl/10 bg-bg-tertiary/40">
              {providersToManage.map((provider) => {
                const { labelKey, icon: Icon } = PROVIDER_META[provider];
                const isLinked = linkedProviders.includes(provider);
                const canUnlinkThis = linkedProviders.some(
                  (p) => p !== provider && availableProviders.includes(p)
                );
                const canLinkThis = availableProviders.includes(provider);
                const isBusyHere = loading && activeProvider === provider;
                return (
                  <div
                    key={provider}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 text-text-secondary flex-shrink-0" />
                      <span className="text-sm text-text-primary">{t(labelKey)}</span>
                      {isLinked && (
                        <span className="text-2xs text-text-tertiary">
                          {t('social.account.connected')}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {isLinked ? (
                        canUnlinkThis && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Unlink}
                            isLoading={isBusyHere}
                            disabled={loading}
                            onClick={() => void handleUnlink(provider)}
                          >
                            {t('social.account.unlink')}
                          </Button>
                        )
                      ) : canLinkThis ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={Link2}
                            isLoading={isBusyHere}
                            disabled={loading}
                            onClick={() => void handleLink(provider)}
                          >
                            {t('social.account.link')}
                          </Button>
                          {isBusyHere && (
                            <Button size="sm" variant="ghost" icon={X} onClick={cancelLogin}>
                              {t('common.actions.cancel')}
                            </Button>
                          )}
                        </>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            {loading && activeProvider && (
              <div className="text-xs text-text-secondary flex items-start gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                <span>{t('social.account.finishLinking')}</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-hl/5">
            <Button variant="secondary" icon={LogOut} onClick={logout} disabled={loading}>
              {t('social.account.signOut')}
            </Button>
            <Button
              variant="danger"
              icon={Trash2}
              onClick={() => setDeleteConfirmOpen(true)}
              disabled={loading}
            >
              {t('social.account.deleteAccount')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  icon={SteamIcon}
                  onClick={() => void handleLogin('steam')}
                  isLoading={loading && activeProvider === 'steam'}
                  disabled={loading}
                >
                  {t('social.account.signInWithSteam')}
                </Button>
                {discordAvailable && (
                  <Button
                    variant="secondary"
                    icon={DiscordIcon}
                    onClick={() => void handleLogin('discord')}
                    isLoading={loading && activeProvider === 'discord'}
                    disabled={loading}
                  >
                    {t('social.account.signInWithDiscord')}
                  </Button>
                )}
                {loading && (
                  <Button variant="secondary" icon={X} onClick={cancelLogin}>
                    {t('common.actions.cancel')}
                  </Button>
                )}
              </div>
              {showKeyringNotice && <KeyringNotice />}
            </div>
            <div className="text-xs text-text-secondary flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 flex-shrink-0" />
              <span>
                {discordAvailable
                  ? t('social.account.opensProviderInBrowser')
                  : t('social.account.opensSteamInBrowser')}
              </span>
            </div>
            {loading && (
              <div className="text-xs text-text-secondary flex items-start gap-1.5">
                <ExternalLink className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                <span>
                  {activeProvider === 'discord'
                    ? t('social.account.finishSigningInDiscord')
                    : t('social.account.finishSigningIn')}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={deleteConfirmOpen}
        onCancel={() => setDeleteConfirmOpen(false)}
        onConfirm={handleDelete}
        title={t('social.account.deleteAccountTitle')}
        message={t('social.account.deleteMessage')}
        confirmLabel={t('social.account.deleteAccount')}
        variant="danger"
      />
    </div>
  );
}
