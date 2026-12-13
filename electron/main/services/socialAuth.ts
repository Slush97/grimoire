// Login lifecycle for Grimoire Social. Drives the Steam OpenID flow in the
// user's default browser (Steam Guard + password manager + sign-in trust all
// work best there) and waits for the grimoire://auth/done deep link to come
// back through the OS protocol handler. Persists the session token via
// Electron's ASYNC safeStorage API; on Linux without a real keychain
// (gnome-libsecret / kwallet / Portal) we refuse to persist per ADR-011.
//
// The session bearer itself lives in social.ts module memory and is set via
// social.setSessionToken. The renderer never imports either module; it talks
// to the social IPC handlers, which delegate here.

import { app, safeStorage, shell } from 'electron';
import { randomBytes } from 'crypto';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { join } from 'path';
import type { AuthProvider } from '@grimoire/social-types';
import type { SocialPersistenceMode, SocialSessionStatus } from '../../../src/types/social';
import {
    beginLinkProvider,
    completeLinkProvider,
    getAuthBeginUrl,
    getMe,
    setSessionToken,
    logout as logoutOnServer,
    unlinkProvider as unlinkProviderOnServer,
    SocialApiError,
} from './social';

const SESSION_FILE_NAME = 'grimoire-social-session.enc';

interface PersistedSession {
    token: string;
    expires_at: number;
}

export type PersistenceMode = SocialPersistenceMode;
export type SessionStatus = SocialSessionStatus;

let cachedUser: SessionStatus['user'] = null;
let cachedLinkedProviders: AuthProvider[] = [];
let sessionExpiresAt: number | null = null;
let cachedAvailability: boolean | null = null;

const sessionEvents = new EventEmitter();

/** Subscribe to session changes (login, logout, hydrate, server-side
 *  invalidation). Returns an unsubscribe function. */
export function onSessionChanged(listener: (status: SessionStatus) => void): () => void {
    sessionEvents.on('change', listener);
    return () => sessionEvents.off('change', listener);
}

function emitChange(): void {
    sessionEvents.emit('change', getSessionStatus());
}

/** Whether safeStorage can persist a secret on this OS WITH a real keychain
 *  behind it. On Linux this returns false if the user has no libsecret /
 *  kwallet / Portal — we refuse to persist plaintext-equivalent. */
function canPersistSecurely(): boolean {
    if (cachedAvailability !== null) return cachedAvailability;
    if (!app.isReady()) {
        // Don't latch the answer before ready; on Linux availability isn't
        // knowable until after the ready event.
        return false;
    }
    if (!safeStorage.isEncryptionAvailable()) {
        cachedAvailability = false;
        return false;
    }
    if (process.platform === 'linux') {
        const backend = safeStorage.getSelectedStorageBackend();
        if (backend === 'basic_text' || backend === 'unknown') {
            cachedAvailability = false;
            return false;
        }
    }
    cachedAvailability = true;
    return true;
}

export function getPersistenceMode(): PersistenceMode {
    return canPersistSecurely() ? 'os-keychain' : 'session-only';
}

export function getSessionStatus(): SessionStatus {
    return {
        signedIn: cachedUser !== null,
        user: cachedUser,
        linkedProviders: cachedLinkedProviders,
        persistenceMode: getPersistenceMode(),
        expiresAt: sessionExpiresAt,
    };
}

function sessionFilePath(): string {
    return join(app.getPath('userData'), SESSION_FILE_NAME);
}

async function persistSession(shape: PersistedSession): Promise<void> {
    const encrypted = await safeStorage.encryptString(JSON.stringify(shape));
    await fs.writeFile(sessionFilePath(), encrypted);
}

async function clearPersistedSession(): Promise<void> {
    try {
        await fs.unlink(sessionFilePath());
    } catch {
        // No file or already gone — both fine.
    }
}

/** Restore an existing token from disk on app start. Called once from the
 *  app.whenReady() path. If decryption or /me both fail, the local session
 *  is cleared and the user is signed-out cleanly. */
export async function hydrateOnBoot(): Promise<void> {
    if (!canPersistSecurely()) return;
    let data: Buffer;
    try {
        data = await fs.readFile(sessionFilePath());
    } catch {
        return;
    }
    let shape: PersistedSession;
    try {
        const decrypted = await safeStorage.decryptString(data);
        shape = JSON.parse(decrypted) as PersistedSession;
    } catch (err) {
        console.warn('[socialAuth] Could not decrypt persisted session, clearing:', err);
        await clearPersistedSession();
        return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (!shape.token || shape.expires_at < nowSec + 60) {
        await clearPersistedSession();
        return;
    }
    setSessionToken(shape.token);
    sessionExpiresAt = shape.expires_at;
    try {
        const me = await getMe();
        cachedUser = me.user;
        cachedLinkedProviders = me.linked_providers ?? ['steam'];
        emitChange();
    } catch (err) {
        if (err instanceof SocialApiError && err.status === 401) {
            // Server doesn't recognize the token any more; clean state.
            setSessionToken(null);
            sessionExpiresAt = null;
            await clearPersistedSession();
            return;
        }
        // Network error etc.: keep the token in memory (next /me call will
        // try again) but don't pretend we have a user yet.
        console.warn('[socialAuth] /me failed during hydrate; will retry on demand:', err);
    }
}

interface AuthLoginCallbackParts {
    kind: 'login';
    token: string;
    expiresAt: number;
    state: string | null;
}

interface AuthLinkCallbackParts {
    kind: 'link';
    status: string | null;
    code: string | null;
    provider: AuthProvider | null;
    state: string | null;
}

type AuthCallbackParts = AuthLoginCallbackParts | AuthLinkCallbackParts;

const ALLOWED_PROVIDER_HOSTS: Record<AuthProvider, ReadonlySet<string>> = {
    steam: new Set(['steamcommunity.com']),
    discord: new Set(['discord.com']),
};

/** Ensure the Worker-returned OAuth/OpenID URL points to the expected HTTPS
 *  provider origin before opening it in the user's browser. */
export function validateProviderAuthUrl(provider: AuthProvider, rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Grimoire Social returned an invalid sign-in URL.');
    }
    if (parsed.protocol !== 'https:' || !ALLOWED_PROVIDER_HOSTS[provider].has(parsed.hostname.toLowerCase())) {
        throw new Error(`Grimoire Social returned an unexpected sign-in host for ${provider}.`);
    }
    return parsed.toString();
}

function parseGrimoireAuthUrl(url: string): AuthCallbackParts | null {
    if (!url.toLowerCase().startsWith('grimoire://')) return null;
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    const segments = [parsed.host, ...parsed.pathname.split('/')].filter(Boolean);
    if (segments[0] !== 'auth') return null;

    if (segments[1] === 'done') {
        const token = parsed.searchParams.get('token');
        if (!token) return null;
        const expRaw = parsed.searchParams.get('expires_at');
        const expiresAt = expRaw ? Number(expRaw) : NaN;
        return {
            kind: 'login',
            token,
            expiresAt: Number.isFinite(expiresAt) ? expiresAt : defaultExpiry(),
            state: parsed.searchParams.get('state'),
        };
    }

    if (segments[1] === 'link-done') {
        const status = parsed.searchParams.get('status');
        const code = parsed.searchParams.get('code');
        const providerRaw = parsed.searchParams.get('provider');
        const provider: AuthProvider | null =
            providerRaw === 'steam' || providerRaw === 'discord' ? providerRaw : null;
        return {
            kind: 'link',
            status,
            code,
            provider,
            state: parsed.searchParams.get('state'),
        };
    }

    return null;
}

/** Constant-time compare for the OAuth-style state nonce. Same shape as the
 *  Worker's compare; the strings are short hex so a non-CT compare leaks
 *  almost nothing, but we keep the pattern uniform. */
function timingSafeEqualStr(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

function defaultExpiry(): number {
    return Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
}

/** Cheap recognizer for the main-process protocol dispatcher. */
export function isGrimoireAuthUrl(url: string): boolean {
    return parseGrimoireAuthUrl(url) !== null;
}

// 10 min cap. Steam OpenID round-trips are seconds when the user is already
// logged into Steam in their browser; the long tail is Steam Guard email
// codes. Longer than this and the user has almost certainly abandoned.
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

interface ActiveLogin {
    id: number;
    kind: 'login' | 'link';
    resolve: (parts: AuthCallbackParts) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
    // 32-byte hex nonce minted at login/link time and round-tripped through
    // the provider + Worker. Refuses any callback whose state does not match.
    state: string;
}

let nextFlowId = 1;
let activeLoginResolver: ActiveLogin | null = null;

/** Reject and clear the active login or link (if any) with the given error.
 *  When expectedId is provided, only clears if that flow is still active. */
function rejectActiveLogin(err: Error, expectedId?: number): void {
    const current = activeLoginResolver;
    if (!current) return;
    if (expectedId !== undefined && current.id !== expectedId) return;
    activeLoginResolver = null;
    clearTimeout(current.timer);
    current.reject(err);
}

/** Cancel an in-flight external-browser sign-in or account link. */
export function cancelLogin(): void {
    rejectActiveLogin(new Error('Sign-in cancelled'));
}

/** Open the provider sign-in URL (Steam or Discord) in the user's default
 *  browser. Resolves when grimoire://auth/done?token=... comes back through
 *  the OS protocol handler, or rejects on timeout / cancel. */
export async function login(provider: AuthProvider = 'steam'): Promise<SessionStatus> {
    if (activeLoginResolver) {
        throw new Error('A Grimoire Social sign-in or link is already in progress');
    }

    const state = randomBytes(32).toString('hex');
    const flowId = nextFlowId++;

    const result = await new Promise<AuthCallbackParts>((resolve, reject) => {
        const timer = setTimeout(() => {
            rejectActiveLogin(
                new Error(
                    'Sign-in timed out. Finish in your browser and try again, or cancel and retry.'
                ),
                flowId
            );
        }, LOGIN_TIMEOUT_MS);
        activeLoginResolver = { id: flowId, kind: 'login', resolve, reject, timer, state };

        const beginUrl = `${getAuthBeginUrl(provider)}?state=${encodeURIComponent(state)}`;
        shell.openExternal(beginUrl).catch((err) => {
            rejectActiveLogin(err instanceof Error ? err : new Error(String(err)), flowId);
        });
    });

    if (result.kind !== 'login') {
        throw new Error('Unexpected callback during sign-in');
    }

    setSessionToken(result.token);
    sessionExpiresAt = result.expiresAt;
    if (canPersistSecurely()) {
        try {
            await persistSession({ token: result.token, expires_at: result.expiresAt });
        } catch (err) {
            console.warn('[socialAuth] Failed to persist session, continuing in-memory:', err);
        }
    }

    try {
        const me = await getMe();
        cachedUser = me.user;
        cachedLinkedProviders = me.linked_providers ?? ['steam'];
    } catch (err) {
        setSessionToken(null);
        sessionExpiresAt = null;
        cachedLinkedProviders = [];
        await clearPersistedSession();
        emitChange();
        throw err;
    }

    emitChange();
    return getSessionStatus();
}

/** Link an additional identity provider (Steam or Discord) to the currently
 *  signed-in account. Reserves the active flow before contacting the Worker so
 *  cancelLogin() works immediately and overlapping flows cannot collide. */
export async function linkProvider(provider: AuthProvider): Promise<SessionStatus> {
    if (!cachedUser) {
        throw new Error('Sign in before linking another account');
    }
    if (activeLoginResolver) {
        throw new Error('A Grimoire Social sign-in or link is already in progress');
    }

    const state = randomBytes(32).toString('hex');
    const flowId = nextFlowId++;

    const result = await new Promise<AuthCallbackParts>((resolve, reject) => {
        const timer = setTimeout(() => {
            rejectActiveLogin(
                new Error(
                    'Account linking timed out. Finish in your browser and try again.'
                ),
                flowId
            );
        }, LOGIN_TIMEOUT_MS);
        activeLoginResolver = { id: flowId, kind: 'link', resolve, reject, timer, state };

        void (async () => {
            try {
                const { redirect_url } = await beginLinkProvider(provider, state);
                if (activeLoginResolver?.id !== flowId) return;
                const safeUrl = validateProviderAuthUrl(provider, redirect_url);
                await shell.openExternal(safeUrl);
            } catch (err) {
                rejectActiveLogin(err instanceof Error ? err : new Error(String(err)), flowId);
            }
        })();
    });

    if (result.kind !== 'link') {
        throw new Error('Unexpected callback during account linking');
    }
    if (result.status === 'cancelled') {
        throw new Error('Account linking cancelled');
    }

    let finalStatus = result.status;
    let linkedProvidersFromComplete: AuthProvider[] | null = null;
    if (result.code) {
        const completed = await completeLinkProvider(result.code, state);
        finalStatus = completed.status;
        linkedProvidersFromComplete = completed.linked_providers;
    }

    if (finalStatus === 'conflict') {
        throw new Error(
            'That account is already linked to another Grimoire profile.'
        );
    }
    if (finalStatus !== 'ok' && finalStatus !== 'already_linked') {
        throw new Error('Could not link account. Try again.');
    }

    const me = await getMe();
    cachedUser = me.user;
    cachedLinkedProviders = me.linked_providers ?? linkedProvidersFromComplete ?? ['steam'];
    emitChange();
    return getSessionStatus();
}

/** Remove a linked provider from the signed-in account. The Worker refuses
 *  to unlink the user's last remaining sign-in method. */
export async function unlinkProvider(provider: AuthProvider): Promise<SessionStatus> {
    const res = await unlinkProviderOnServer(provider);
    cachedLinkedProviders = res.linked_providers;
    emitChange();
    return getSessionStatus();
}

/** Local + remote sign-out. Best-effort calls /v1/auth/logout, then clears
 *  the persisted session file regardless of network result. */
export async function logout(): Promise<SessionStatus> {
    try {
        await logoutOnServer();
    } catch {
        // logoutOnServer already swallows expected errors; this is a safety net.
    }
    cachedUser = null;
    cachedLinkedProviders = [];
    sessionExpiresAt = null;
    setSessionToken(null);
    await clearPersistedSession();
    emitChange();
    return getSessionStatus();
}

/** Called after a successful DELETE /v1/me so the local state matches.
 *  Distinct from logout() because the server has already invalidated. */
export async function clearLocalAfterAccountDeletion(): Promise<void> {
    cachedUser = null;
    cachedLinkedProviders = [];
    sessionExpiresAt = null;
    setSessionToken(null);
    await clearPersistedSession();
    emitChange();
}

/** Handle a grimoire://auth/done or grimoire://auth/link-done URL that arrived
 *  via the OS protocol handler. */
export async function handleProtocolAuthCallback(url: string): Promise<void> {
    const parts = parseGrimoireAuthUrl(url);
    if (!parts) return;
    const current = activeLoginResolver;
    if (!current) {
        console.warn('[socialAuth] dropping auth callback with no active flow');
        return;
    }
    if (parts.kind !== current.kind || !parts.state || !timingSafeEqualStr(parts.state, current.state)) {
        rejectActiveLogin(
            new Error('Auth callback did not match this request. Try again.')
        );
        return;
    }
    activeLoginResolver = null;
    clearTimeout(current.timer);
    current.resolve(parts);
}
