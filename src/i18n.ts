import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import enCatalog from './locales/en/translation.json';

/**
 * Eagerly bundle only English (`en/translation.json`, the fallback catalog) so
 * startup stays synchronous and flash-free without parsing ~900 KB of unused
 * non-English locale JSONs on every boot. All other bundled locales under
 * `src/locales/<lng>/translation.json` are discovered automatically via lazy
 * dynamic import() chunks and loaded on demand when selected or detected.
 */
export const FALLBACK_LANGUAGE = 'en';

const lazyCatalogLoaders = import.meta.glob('./locales/*/translation.json') as Record<
  string,
  () => Promise<{ default: Record<string, unknown> }>
>;

const bundledLocaleLoaders = new Map<string, () => Promise<{ default: Record<string, unknown> }>>();
for (const [path, loader] of Object.entries(lazyCatalogLoaders)) {
  const match = path.match(/\/locales\/([^/]+)\/translation\.json$/);
  if (!match) continue;
  const code = match[1];
  if (code === FALLBACK_LANGUAGE) continue;
  bundledLocaleLoaders.set(code, loader);
}

const inflightBundledLoads = new Map<string, Promise<boolean>>();

const resources: Record<string, { translation: Record<string, unknown> }> = {
  [FALLBACK_LANGUAGE]: { translation: enCatalog as Record<string, unknown> },
};

function hasBundledLocale(code: string | null | undefined): boolean {
  return !!code && (code === FALLBACK_LANGUAGE || bundledLocaleLoaders.has(code));
}

/** Lazy-load a bundled non-English catalog chunk into i18next. Safe to call
 *  repeatedly; concurrent callers share one in-flight import. */
export async function loadBundledLocale(code: string): Promise<boolean> {
  if (!code) return false;
  if (i18n.hasResourceBundle(code, 'translation')) return true;
  const loader = bundledLocaleLoaders.get(code);
  if (!loader) return false;

  const existing = inflightBundledLoads.get(code);
  if (existing) return existing;

  const task = loader()
    .then((mod) => {
      i18n.addResourceBundle(code, 'translation', mod.default, true, true);
      return true;
    })
    .catch((err) => {
      console.warn(`[i18n] Failed to load bundled locale "${code}":`, err);
      return false;
    })
    .finally(() => {
      inflightBundledLoads.delete(code);
    });

  inflightBundledLoads.set(code, task);
  return task;
}

/** True if a catalog for this code is available locally (already loaded,
 *  bundled as a lazy chunk, or downloaded). */
export function isLanguageAvailable(code: string | null | undefined): boolean {
  return !!code && (i18n.hasResourceBundle(code, 'translation') || bundledLocaleLoaders.has(code));
}

/** Merge a downloaded catalog into i18next so the language becomes selectable
 *  and t() resolves against it. Safe to call repeatedly (deep-merges/overwrites). */
export function registerDownloadedCatalog(
  code: string,
  catalog: Record<string, unknown>
): void {
  i18n.addResourceBundle(code, 'translation', catalog, true, true);
}

/**
 * localStorage mirror of the persisted AppSettings.language. It exists only so
 * startup is flash-free: the renderer reads it synchronously at init, before the
 * async settings IPC returns. AppSettings stays the source of truth;
 * applyLanguagePreference keeps this cache in sync.
 */
const LANGUAGE_CACHE_KEY = 'grimoire.language';

/**
 * Best match from what Chromium (and therefore Electron) reports for the OS. A
 * region tag is tried first, then trimmed: 'pt-BR' tries a 'pt-BR' catalog, then
 * 'pt', then falls back to English.
 */
function detectFromNavigator(): string {
  if (typeof navigator === 'undefined') return FALLBACK_LANGUAGE;
  const candidates = [navigator.language, ...(navigator.languages ?? [])];
  for (const raw of candidates) {
    if (!raw) continue;
    if (hasBundledLocale(raw)) return raw;
    const base = raw.split('-')[0];
    if (base && hasBundledLocale(base)) return base;
  }
  return FALLBACK_LANGUAGE;
}

/** Target initial language: a previously chosen override (cached) wins,
 *  otherwise OS detection. */
function detectDesiredInitialLanguage(): string {
  try {
    const cached = localStorage.getItem(LANGUAGE_CACHE_KEY);
    if (cached && hasBundledLocale(cached)) return cached;
  } catch {
    // localStorage can throw (disabled storage); ignore and fall through.
  }
  return detectFromNavigator();
}

let desiredLanguage: string = FALLBACK_LANGUAGE;

function switchToLanguage(target: string): Promise<void> {
  desiredLanguage = target;
  if (i18n.hasResourceBundle(target, 'translation')) {
    if (i18n.language !== target) {
      return i18n.changeLanguage(target).then(() => {});
    }
    return Promise.resolve();
  }
  if (bundledLocaleLoaders.has(target)) {
    return loadBundledLocale(target).then((loaded) => {
      if (loaded && desiredLanguage === target && i18n.language !== target) {
        return i18n.changeLanguage(target).then(() => {});
      }
    });
  }
  return Promise.resolve();
}

/**
 * Apply the persisted language preference, mirroring the dateFormat pattern: the
 * appStore calls this on settings load and save.
 *
 * A null/empty preference means "follow the OS" and clears the cache. A concrete
 * code is always cached (so the choice survives a restart) even if its catalog
 * has not been registered yet; bundled locales load their lazy chunk on demand
 * and downloaded catalogs are re-applied by hydrateDownloadedLocales.
 */
export function applyLanguagePreference(lang: string | null | undefined): void {
  if (!lang) {
    try {
      localStorage.removeItem(LANGUAGE_CACHE_KEY);
    } catch {
      // ignore storage failures; the in-memory language still updates below
    }
    switchToLanguage(detectFromNavigator());
    return;
  }
  try {
    localStorage.setItem(LANGUAGE_CACHE_KEY, lang);
  } catch {
    // ignore storage failures; the in-memory language still updates below
  }
  if (isLanguageAvailable(lang)) {
    switchToLanguage(lang);
  } else {
    desiredLanguage = lang;
  }
}

/**
 * Register every previously downloaded language catalog (cached to disk by the
 * main process) so it becomes selectable, then re-apply the saved preference in
 * case the user's chosen language was one of them. Call once at renderer startup.
 */
export async function hydrateDownloadedLocales(): Promise<string[]> {
  const api = window.electronAPI?.locales;
  const codes: string[] = [];
  if (api) {
    try {
      const downloaded = await api.listDownloaded();
      for (const { code, catalog } of downloaded) {
        registerDownloadedCatalog(code, catalog);
        codes.push(code);
      }
    } catch {
      // Offline or IPC failure: keep whatever bundled languages we already have.
    }
  }
  try {
    const cached = localStorage.getItem(LANGUAGE_CACHE_KEY);
    if (cached) applyLanguagePreference(cached);
  } catch {
    // localStorage unavailable; bundled-language users are unaffected.
  }
  // In the background, pull any translation fixes published to `main` since these
  // catalogs were downloaded. Non-blocking so it never delays first paint.
  if (api) void refreshDownloadedCatalogs(api);
  return codes;
}

/**
 * Re-fetch downloaded catalogs and live-swap any that changed on `main`. If the
 * active language was among them, nudge i18next so mounted components re-render
 * with the updated strings. Silent on failure (offline, etc.).
 */
async function refreshDownloadedCatalogs(
  api: NonNullable<typeof window.electronAPI>['locales']
): Promise<void> {
  try {
    const updated = await api.refresh();
    if (!updated.length) return;
    for (const { code, catalog } of updated) registerDownloadedCatalog(code, catalog);
    const active = i18n.language;
    if (updated.some((u) => u.code === active)) void i18n.changeLanguage(active);
  } catch {
    // Offline or IPC failure: users keep their cached catalogs.
  }
}

/** Human-readable name for a language code, in that language's own form
 *  ('de' -> 'Deutsch'). Falls back to the raw code if Intl can't resolve it. */
export function languageDisplayName(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

i18n.use(initReactI18next);

const initialDesired = detectDesiredInitialLanguage();
desiredLanguage = initialDesired;

// initAsync:false loads the English fallback resource synchronously so t() is
// ready before first paint with no Suspense boundary; if the user's preferred
// language is another bundled locale, load its chunk right away.
void i18n.init({
  resources,
  lng: FALLBACK_LANGUAGE,
  fallbackLng: FALLBACK_LANGUAGE,
  defaultNS: 'translation',
  interpolation: { escapeValue: false }, // React escapes output already
  returnNull: false,
  initAsync: false,
  react: { useSuspense: false },
});

let initialLocalePromise: Promise<void> | null = null;
if (initialDesired !== FALLBACK_LANGUAGE && bundledLocaleLoaders.has(initialDesired)) {
  initialLocalePromise = switchToLanguage(initialDesired);
}

/** True when startup detected a non-English bundled locale whose lazy chunk is still loading. */
export function needsInitialLocaleLoad(): boolean {
  return initialLocalePromise !== null && i18n.language !== desiredLanguage;
}

/**
 * Wait briefly for the selected bundled locale's single lazy chunk before
 * first mount so non-English users avoid an English first-paint flash, while
 * bounding wait time so startup never stalls.
 */
export async function ensureInitialLocaleReady(timeoutMs = 150): Promise<void> {
  const pending = initialLocalePromise;
  if (!pending || i18n.language === desiredLanguage) return;
  await Promise.race([
    pending.catch(() => {}),
    new Promise<void>((resolve) => {
      setTimeout(resolve, timeoutMs);
    }),
  ]);
}

export default i18n;
