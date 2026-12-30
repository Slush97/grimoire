import type { TFunction } from 'i18next';

export interface SettingsSearchEntry {
  section: string;
  category: string;
  label: string;
  description: string;
  target: string;
}

// Labels and descriptions come from the controls' existing translation keys.
export function settingsSearchEntries(
  t: TFunction,
  { socialEnabled = false, modSafetyEnabled = false }: { socialEnabled?: boolean; modSafetyEnabled?: boolean } = {},
): SettingsSearchEntry[] {
  return [
    ...(socialEnabled ? [{ section: 'social', category: t('settings.sections.grimoireSocial'), label: t('settings.sections.grimoireSocial'), description: t('settings.experimental.socialDescription'), target: 'settings-social' }] : []),
    ...(modSafetyEnabled ? [{ section: 'mod-safety', category: t('modSafety.manage'), label: t('modSafety.manage'), description: t('settings.toggles.modSafety'), target: 'settings-mod-safety' }] : []),
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.sections.appearance'), description: '', target: 'settings-appearance-settings-sections-appearance-card' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.theme.title'), description: [t('settings.appearance.theme.dark'), t('settings.appearance.theme.oled'), t('settings.appearance.theme.light')].join(', '), target: 'settings-theme' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.nav.language'), description: '', target: 'settings-appearance-settings-nav-language-card' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.sections.experimentalFeatures'), description: '', target: 'settings-experimental-settings-sections-experimentalFeatures-card' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.experimental.statsDashboard'), description: t('settings.experimental.statsDashboardDescription'), target: 'settings-experimental-settings-experimental-statsDashboard-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.experimental.crosshairDesigner'), description: t('settings.experimental.crosshairDesignerDescription'), target: 'settings-experimental-settings-experimental-crosshairDesigner-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.sections.grimoireSocial'), description: t('settings.experimental.socialDescription'), target: 'settings-experimental-settings-sections-grimoireSocial-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.experimental.fixUnknownMods'), description: t('settings.toggles.fixUnknown'), target: 'settings-experimental-settings-experimental-fixUnknownMods-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.experimental.vpkImprint'), description: t('settings.toggles.vpkImprint'), target: 'settings-experimental-settings-experimental-vpkImprint-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('modSafety.manage'), description: t('settings.toggles.modSafety'), target: 'settings-experimental-modSafety-manage-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.experimental.deadworksServers'), description: t('settings.toggles.deadworks'), target: 'settings-experimental-settings-experimental-deadworksServers-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.experimental.foundry'), description: '', target: 'settings-experimental-settings-experimental-foundry-toggle' },
    { section: 'experimental', category: t('settings.sections.experimentalFeatures'), label: t('settings.preferences.developerMode'), description: t('settings.preferences.developerModeDescription'), target: 'settings-experimental-settings-preferences-developerMode-toggle' },
    { section: 'game', category: t('settings.nav.game'), label: t('settings.sections.gameConfiguration'), description: '', target: 'settings-game-settings-sections-gameConfiguration-card' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.sections.maintenance'), description: '', target: 'settings-maintenance-settings-sections-maintenance-card' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.sections.modDatabaseCache'), description: `${t('settings.cache.syncDatabase')}. ${t('settings.cache.wipeCache')}`, target: 'settings-maintenance-settings-sections-modDatabaseCache-card' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.sections.localPreviewCache'), description: t('settings.cache.previewDescription'), target: 'settings-maintenance-settings-sections-localPreviewCache-card' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.sections.preferences'), description: '', target: 'settings-preferences-settings-sections-preferences-card' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.expandLocker'), description: t('settings.toggles.expandLocker'), target: 'settings-preferences-settings-preferences-expandLocker-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.groupClickOpensDetails'), description: t('settings.toggles.groupClickOpensDetails'), target: 'settings-preferences-settings-preferences-groupClickOpensDetails-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.confirmProfileUpdate'), description: t('settings.toggles.confirmProfileUpdate'), target: 'settings-preferences-settings-preferences-confirmProfileUpdate-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.promptOptionalRequirements'), description: t('settings.toggles.promptOptionalRequirements'), target: 'settings-preferences-settings-preferences-promptOptionalRequirements-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.cycleTagFilters'), description: t('settings.toggles.cycleTagFilters'), target: 'settings-preferences-settings-preferences-cycleTagFilters-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.ignoreOverlap'), description: t('settings.toggles.ignoreOverlap'), target: 'settings-preferences-settings-preferences-ignoreOverlap-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.keepModBackups'), description: t('settings.toggles.keepModBackups'), target: 'settings-preferences-settings-preferences-keepModBackups-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.sections.installationAndUpdates'), description: '', target: 'settings-preferences-settings-sections-installationAndUpdates-card' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.switchVariants'), description: t('settings.toggles.switchVariants'), target: 'settings-preferences-settings-preferences-switchVariants-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.enableAfterDownload'), description: t('settings.toggles.enableAfterDownload'), target: 'settings-preferences-settings-preferences-enableAfterDownload-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.autoMatchRemainingFiles'), description: t('settings.toggles.autoMatchRemainingFiles'), target: 'settings-preferences-settings-preferences-autoMatchRemainingFiles-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.skipModReplacementConfirmation'), description: t('settings.toggles.skipModReplacementConfirmation'), target: 'settings-preferences-settings-preferences-skipModReplacementConfirmation-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.swapManualReplacementActions'), description: t('settings.toggles.swapManualReplacementActions'), target: 'settings-preferences-settings-preferences-swapManualReplacementActions-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.sections.integrations'), description: '', target: 'settings-preferences-settings-sections-integrations-card' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('forge.settings.toggleLabel'), description: '', target: 'settings-preferences-forge-settings-toggleLabel-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('forge.settings.complockLabel'), description: t('forge.settings.complockDescription'), target: 'settings-preferences-complock-builder-toggle' },
    { section: 'preferences', category: t('settings.sections.preferences'), label: t('settings.preferences.discordRpc'), description: t('settings.toggles.discordRpc'), target: 'settings-preferences-settings-preferences-discordRpc-toggle' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('settings.nav.privacy'), description: '', target: 'settings-privacy-settings-nav-privacy-card' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('settings.preferences.contributeMatchData'), description: t('settings.toggles.contributeSalts'), target: 'settings-privacy-settings-preferences-contributeMatchData-toggle' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('settings.sections.hiddenCreators'), description: t('hiddenCreators.description'), target: 'settings-privacy-settings-sections-hiddenCreators-card' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('hiddenMods.title'), description: t('hiddenMods.description'), target: 'settings-privacy-hiddenMods-title-card' },
    { section: 'support', category: t('settings.sections.support'), label: t('settings.sections.support'), description: '', target: 'settings-support-settings-sections-support-card' },
    { section: 'updates', category: t('settings.sections.updates'), label: t('settings.sections.updates'), description: '', target: 'settings-updates-settings-sections-updates-card' },
    { section: 'updates', category: t('settings.sections.updates'), label: t('settings.updates.autoCheck'), description: t('settings.updates.autoCheckDescription'), target: 'settings-updates-settings-updates-autoCheck-toggle' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.launchButtons.combine'), description: '', target: 'settings-appearance-settings-appearance-launchButtons-combine-toggle' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.sidebar.transparent'), description: '', target: 'settings-appearance-settings-appearance-sidebar-transparent-toggle' },
    { section: 'game', category: t('settings.nav.game'), label: t('settings.gamePath.label'), description: t('settings.gamePath.selectHint'), target: 'settings-game-path' },
    { section: 'game', category: t('settings.nav.game'), label: t('settings.gameinfo.title'), description: t('settings.gameinfo.verifySteam'), target: 'settings-gameinfo' },
    { section: 'game', category: t('settings.nav.game'), label: t('settings.autoexec.title'), description: t('settings.autoexec.description'), target: 'settings-autoexec' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.preferences.dateFormat'), description: t('settings.preferences.dateFormatDescription'), target: 'settings-date-format' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.background.title'), description: '', target: 'settings-background' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.wallpaper.title'), description: t('settings.appearance.wallpaper.description'), target: 'settings-wallpaper' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.maintenance.cleanupAddons'), description: t('settings.maintenance.cleanupDescription'), target: 'settings-cleanup' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.setupWizard.title'), description: t('settings.setupWizard.description'), target: 'settings-reset-setup' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('settings.privacy.nsfwContent'), description: t('settings.privacy.nsfwContentDescription'), target: 'settings-nsfw' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('settings.privacy.revealNsfwOnHover'), description: t('settings.privacy.revealNsfwOnHoverDescription'), target: 'settings-reveal-nsfw-on-hover' },
    { section: 'privacy', category: t('settings.nav.privacy'), label: t('settings.privacy.alwaysShowNsfwTag'), description: t('settings.privacy.alwaysShowNsfwTagDescription'), target: 'settings-browse-always-show-nsfw-tag' },
    { section: 'updates', category: t('settings.sections.updates'), label: t('settings.updates.channel'), description: t('settings.updates.nightlyDescription'), target: 'settings-update-channel' },
    { section: 'performance', category: t('performance.title'), label: t('performance.hub.title'), description: t('performance.description'), target: 'settings-performance' },
    { section: 'performance', category: t('performance.title'), label: t('performance.presetsLabel'), description: [t('performance.hub.community'), t('performance.preset.tier.clean'), t('performance.preset.search')].join(', '), target: 'settings-performance-fps' },
    { section: 'performance', category: t('performance.title'), label: t('performance.advanced'), description: [t('performance.tools.title'), t('performance.version.label'), t('performance.trackLatest.toggle'), t('performance.video.override')].join(', '), target: 'settings-performance-tools' },
    { section: 'performance', category: t('performance.title'), label: t('performance.hub.custom'), description: [t('performance.layers.cpu-engine'), t('performance.layers.particles-physics'), t('performance.layers.textures-memory'), t('performance.optIn.title')].join(', '), target: 'settings-performance-layers' },
    { section: 'performance', category: t('performance.title'), label: t('performance.overrides.title'), description: [t('performance.overrides.key'), t('performance.editFile'), t('performance.editor.title')].join(', '), target: 'settings-performance-pins' },
    { section: 'performance', category: t('performance.title'), label: t('performance.adapt.title'), description: [t('performance.shield.title'), t('performance.shield.label'), t('performance.tools.filter')].join(', '), target: 'settings-performance-shield' },
    { section: 'performance', category: t('performance.title'), label: t('performance.hub.complock'), description: t('performance.catalog.search'), target: 'settings-performance-complock' },
    { section: 'performance', category: t('performance.title'), label: t('performance.patch.title'), description: t('performance.patch.limits'), target: 'settings-performance-guard' },
    { section: 'performance', category: t('performance.title'), label: t('performance.history.recovery'), description: [t('performance.history.working'), t('performance.history.undo'), t('performance.hub.launch')].join(', '), target: 'settings-performance-recovery' },
    { section: 'performance', category: t('performance.title'), label: t('performance.history.title'), description: t('performance.history.confirmed'), target: 'settings-performance-history' },
    { section: 'performance', category: t('performance.title'), label: t('performance.tools.import'), description: t('performance.catalog.formats'), target: 'settings-performance-import' },
    { section: 'performance', category: t('performance.title'), label: t('performance.hub.diagnose'), description: [t('performance.check.title'), t('performance.tools.check')].join(', '), target: 'settings-performance-diagnostics' },
    { section: 'performance', category: t('performance.title'), label: t('performance.hub.share'), description: [t('performance.share.title'), t('performance.share.privacy'), t('performance.tools.share')].join(', '), target: 'settings-performance-share' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.accent.title'), description: '', target: 'settings-accent' },
    { section: 'appearance', category: t('settings.sections.appearance'), label: t('settings.appearance.art.title'), description: t('settings.appearance.art.description'), target: 'settings-launcher-art' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.downloadServers.title'), description: '', target: 'settings-download-servers' },
    { section: 'maintenance', category: t('settings.sections.maintenance'), label: t('settings.downloadProxy.title'), description: t('settings.downloadProxy.description'), target: 'settings-download-proxy' },
  ];
}

function normalize(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}

export function searchSettings(entries: SettingsSearchEntry[], query: string): SettingsSearchEntry[] {
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .filter((entry) => {
      const text = normalize(`${entry.label} ${entry.description} ${entry.category}`);
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => {
      const score = (entry: SettingsSearchEntry) => {
        const label = normalize(entry.label);
        const tokens: string[] = label.match(/[\p{L}\p{N}]+/gu) ?? [];
        return words.reduce((sum, word) => sum + (tokens.includes(word) ? 3 : label.includes(word) ? 1 : 0), 0);
      };
      return score(b) - score(a);
    });
}

const TARGET_PARENTS: Readonly<Partial<Record<string, string>>> = {
  'settings-performance-fps': 'settings-performance',
  'settings-performance-tools': 'settings-performance',
  'settings-performance-layers': 'settings-performance',
  'settings-performance-pins': 'settings-performance',
  'settings-performance-shield': 'settings-performance',
  'settings-performance-complock': 'settings-performance',
  'settings-performance-guard': 'settings-performance',
  'settings-performance-recovery': 'settings-performance',
  'settings-performance-history': 'settings-performance',
  'settings-performance-import': 'settings-performance',
  'settings-performance-diagnostics': 'settings-performance',
  'settings-performance-share': 'settings-performance',
  "settings-theme": "settings-appearance-settings-sections-appearance-card",
  "settings-accent": "settings-appearance-settings-sections-appearance-card",
  "settings-background": "settings-appearance-settings-sections-appearance-card",
  "settings-wallpaper": "settings-appearance-settings-sections-appearance-card",
  "settings-language": "settings-appearance-settings-nav-language-card",
  "settings-date-format": "settings-appearance-settings-nav-language-card",
  "settings-experimental-settings-experimental-statsDashboard-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-experimental-crosshairDesigner-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-sections-grimoireSocial-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-experimental-fixUnknownMods-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-experimental-vpkImprint-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-modSafety-manage-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-experimental-deadworksServers-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-experimental-foundry-toggle": "settings-experimental-settings-sections-experimentalFeatures-card",
  "settings-experimental-settings-preferences-developerMode-toggle": "settings-experimental-settings-preferences-developerMode-card",
  "settings-game-path": "settings-game-settings-sections-gameConfiguration-card",
  "settings-gameinfo": "settings-game-settings-sections-gameConfiguration-card",
  "settings-cleanup": "settings-maintenance-settings-sections-maintenance-card",
  "settings-reset-setup": "settings-maintenance-settings-sections-maintenance-card",
  "settings-preferences-settings-preferences-expandLocker-toggle": "settings-preferences-settings-sections-preferences-card",
  "settings-preferences-settings-preferences-groupClickOpensDetails-toggle": "settings-preferences-settings-sections-preferences-card",
  "settings-preferences-settings-preferences-confirmProfileUpdate-toggle": "settings-preferences-settings-sections-preferences-card",
  "settings-preferences-settings-preferences-ignoreOverlap-toggle": "settings-preferences-settings-sections-preferences-card",
  "settings-preferences-settings-preferences-keepModBackups-toggle": "settings-preferences-settings-sections-preferences-card",
  "settings-preferences-settings-preferences-switchVariants-toggle": "settings-preferences-settings-sections-installationAndUpdates-card",
  "settings-preferences-settings-preferences-enableAfterDownload-toggle": "settings-preferences-settings-sections-installationAndUpdates-card",
  "settings-preferences-settings-preferences-autoMatchRemainingFiles-toggle": "settings-preferences-settings-sections-installationAndUpdates-card",
  "settings-preferences-settings-preferences-skipModReplacementConfirmation-toggle": "settings-preferences-settings-sections-installationAndUpdates-card",
  "settings-preferences-settings-preferences-swapManualReplacementActions-toggle": "settings-preferences-settings-sections-installationAndUpdates-card",
  "settings-preferences-forge-settings-toggleLabel-toggle": "settings-preferences-settings-sections-integrations-card",
  "settings-preferences-complock-builder-toggle": "settings-preferences-settings-sections-integrations-card",
  "settings-preferences-settings-preferences-discordRpc-toggle": "settings-preferences-settings-sections-integrations-card",
  "settings-nsfw": "settings-privacy-settings-nav-privacy-card",
  "settings-reveal-nsfw-on-hover": "settings-privacy-settings-nav-privacy-card",
  "settings-browse-always-show-nsfw-tag": "settings-privacy-settings-nav-privacy-card",
  "settings-privacy-settings-preferences-contributeMatchData-toggle": "settings-privacy-settings-nav-privacy-card",
  "settings-update-channel": "settings-updates-settings-sections-updates-card",
  "settings-updates-settings-updates-autoCheck-toggle": "settings-updates-settings-sections-updates-card",
  "settings-update-version": "settings-updates-settings-sections-updates-card",
  "settings-appearance-settings-appearance-launchButtons-combine-toggle": "settings-art-controls",
  "settings-launcher-art": "settings-art-controls",
  "settings-appearance-settings-appearance-sidebar-transparent-toggle": "settings-art-controls",
  "settings-art-controls": "settings-appearance-settings-sections-appearance-card",
  "settings-autoexec": "settings-game-settings-sections-gameConfiguration-card"
};

export function settingsContentFilter(matches: SettingsSearchEntry[]) {
  const targets = new Set(matches.map((entry) => entry.target));
  const visible = new Set(targets);
  for (const target of targets) {
    let parent = TARGET_PARENTS[target];
    while (parent && !visible.has(parent)) {
      visible.add(parent);
      parent = TARGET_PARENTS[parent];
    }
  }
  return { matches: targets, visible };
}
