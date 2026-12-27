import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { Agent } from 'http';
import { z } from 'zod';
import type { GameBananaDownloadProxyConfig } from '../../../src/types/electron';
import {
    createDownloadProxyAgent,
    createSystemDownloadProxyAgent,
    fetchThroughDownloadProxy,
    isGameBananaProxyTarget,
    isSystemProxyConnectionFailure,
    parseDownloadProxyUrl,
    parseSystemProxyRule,
} from './downloadProxyTransport';
import { fetchChromiumGameBananaDownload, isGameBananaConnectionFailure } from './gamebananaDownloadTransport';

const DEFAULT_NODE_FETCH_FALLBACK_TIMEOUT_MS = 3_000;
const SYSTEM_PROXY_RESOLVE_TIMEOUT_MS = 2_000;

const configSchema = z.object({ enabled: z.boolean(), url: z.string().max(2048) });
const storedSchema = configSchema.extend({ credentials: z.string().optional() });
let cachedAgent: { key: string; agent: Promise<Agent> } | undefined;
let cachedSystemAgent: { key: string; agent: Agent } | undefined;
let pendingSave = Promise.resolve();

type ResolvedProxyAgent = { agent: Agent; source: 'explicit' | 'system' };

function configPath(): string {
    return join(app.getPath('userData'), 'download-proxy.json');
}

function readConfig(): z.infer<typeof storedSchema> {
    const path = configPath();
    if (!existsSync(path)) return { enabled: false, url: '' };
    try {
        const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
        const stored = storedSchema.parse(raw);
        if (stored.url) {
            const url = parseDownloadProxyUrl(stored.url);
            if (url.username || url.password) throw new Error();
        } else if (stored.enabled) throw new Error();
        return stored;
    } catch {
        throw new Error('Download proxy settings could not be read. Save the proxy again or clear it.');
    }
}

export function getGameBananaDownloadProxyConfig(): GameBananaDownloadProxyConfig {
    const stored = readConfig();
    return { enabled: stored.enabled, url: stored.url, hasCredentials: Boolean(stored.credentials) };
}

export function saveGameBananaDownloadProxyConfig(input: unknown): Promise<GameBananaDownloadProxyConfig> {
    const save = pendingSave.then(() => saveConfig(input));
    pendingSave = save.then(() => undefined, () => undefined);
    return save;
}

async function saveConfig(input: unknown): Promise<GameBananaDownloadProxyConfig> {
    const { enabled, url: value } = configSchema.parse(input);
    const stored: z.infer<typeof storedSchema> = { enabled, url: '' };
    if (value.trim()) {
        const url = parseDownloadProxyUrl(value);
        const username = url.username;
        const password = url.password;
        url.username = '';
        url.password = '';
        stored.url = url.toString();
        if (username || password) {
            const secure = safeStorage.isEncryptionAvailable() &&
                (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
            if (!secure) throw new Error('Secure credential storage is unavailable. Use a local proxy without credentials.');
            const encrypted = await safeStorage.encryptString(JSON.stringify({ username, password }));
            stored.credentials = encrypted.toString('base64');
        } else {
            // Saving the redacted endpoint preserves its existing credentials.
            try {
                const previous = readConfig();
                if (previous.url === stored.url) stored.credentials = previous.credentials;
            } catch { /* Explicitly saving a new endpoint also repairs a corrupt config. */ }
        }
    } else if (enabled) {
        throw new Error('Enter a proxy URL before enabling the download proxy.');
    }
    const path = configPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, JSON.stringify(stored), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
    cachedAgent = undefined;
    cachedSystemAgent = undefined;
    return getGameBananaDownloadProxyConfig();
}

async function resolveProxyRuleWithTimeout(
    resolver: (url: string) => Promise<string>,
    context: unknown,
    target: string,
    timeoutMs: number,
    signal?: AbortSignal,
): Promise<string | undefined> {
    if (signal?.aborted) {
        throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'));
        };
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(undefined);
        }, timeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        Promise.resolve()
            .then(() => resolver.call(context, target))
            .then(
                (rule) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve(rule);
                },
                () => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve(undefined);
                },
            );
    });
}

async function resolveSystemProxyAgent(
    target: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<Agent | undefined> {
    const signal = options?.signal;
    const timeoutMs = Math.min(SYSTEM_PROXY_RESOLVE_TIMEOUT_MS, options?.timeoutMs ?? SYSTEM_PROXY_RESOLVE_TIMEOUT_MS);
    try {
        const electron = await import('electron');
        if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
        if (typeof electron.app?.isReady === 'function' && !electron.app.isReady()) return undefined;
        const defaultSession = electron.session?.defaultSession;
        const resolver = defaultSession?.resolveProxy;
        if (typeof resolver !== 'function') return undefined;
        const rule = await resolveProxyRuleWithTimeout(resolver, defaultSession, target, timeoutMs, signal);
        if (!rule) return undefined;
        const proxyUrl = parseSystemProxyRule(rule);
        if (!proxyUrl) return undefined;
        const key = proxyUrl.toString();
        if (cachedSystemAgent?.key !== key) {
            cachedSystemAgent = { key, agent: createSystemDownloadProxyAgent(proxyUrl) };
        }
        return cachedSystemAgent.agent;
    } catch (error) {
        if (signal?.aborted) throw error;
        return undefined;
    }
}

async function resolveDownloadProxyAgent(
    target: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<ResolvedProxyAgent | undefined> {
    if (!isGameBananaProxyTarget(new URL(target))) return undefined;
    const stored = readConfig();
    if (!stored.enabled) {
        const systemAgent = await resolveSystemProxyAgent(target, options);
        return systemAgent ? { agent: systemAgent, source: 'system' } : undefined;
    }
    const key = JSON.stringify(stored);
    if (cachedAgent?.key !== key) {
        const agent = (async () => {
            const url = parseDownloadProxyUrl(stored.url);
            if (stored.credentials) {
                try {
                    const plaintext = await safeStorage.decryptString(Buffer.from(stored.credentials, 'base64'));
                    const raw: unknown = JSON.parse(plaintext);
                    const credentials = z.object({ username: z.string(), password: z.string() }).parse(raw);
                    url.username = credentials.username;
                    url.password = credentials.password;
                } catch {
                    throw new Error('The saved proxy credentials could not be read. Enter the proxy URL again.');
                }
            }
            return createDownloadProxyAgent(url);
        })();
        cachedAgent = { key, agent };
        // A temporarily locked keychain can be retried on the next request.
        void agent.catch(() => { if (cachedAgent?.agent === agent) cachedAgent = undefined; });
    }
    return { agent: await cachedAgent.agent, source: 'explicit' };
}

export async function getGameBananaDownloadProxyAgent(target: string): Promise<Agent | undefined> {
    return (await resolveDownloadProxyAgent(target))?.agent;
}

export function createGameBananaDownloadFetch(
    nodeFallbackTimeoutMs = DEFAULT_NODE_FETCH_FALLBACK_TIMEOUT_MS,
): typeof globalThis.fetch {
    return async (input, init) => {
        const request = new Request(input, init);
        const target = new URL(request.url);
        const started = Date.now();
        const resolved = await resolveDownloadProxyAgent(request.url, {
            signal: request.signal,
            timeoutMs: nodeFallbackTimeoutMs,
        });
        const remainingNodeTimeoutMs = Math.max(1, nodeFallbackTimeoutMs - (Date.now() - started));
        if (resolved) {
            if (resolved.source === 'explicit') return fetchThroughDownloadProxy(request, resolved.agent);
            const timeoutController = new AbortController();
            const timeoutError = Object.assign(
                new Error(`System proxy connection timed out after ${nodeFallbackTimeoutMs / 1000} seconds`),
                { code: 'ETIMEDOUT' },
            );
            const timer = setTimeout(() => timeoutController.abort(timeoutError), remainingNodeTimeoutMs);
            const combinedSignal = AbortSignal.any([request.signal, timeoutController.signal]);
            try {
                const response = await fetchThroughDownloadProxy(
                    new Request(request, { signal: combinedSignal }),
                    resolved.agent,
                );
                if (response.status === 407) {
                    await response.body?.cancel().catch(() => undefined);
                    console.warn('[download] System proxy requested authentication in Node; retrying with Chromium:', target.hostname);
                    return fetchChromiumGameBananaDownload(request);
                }
                return response;
            } catch (error) {
                request.signal.throwIfAborted();
                const cause = timeoutController.signal.aborted ? timeoutError : error;
                if (!isSystemProxyConnectionFailure(cause)) throw error;
                console.warn('[download] System proxy request failed in Node; retrying with Chromium:', target.hostname);
                return fetchChromiumGameBananaDownload(request);
            } finally {
                clearTimeout(timer);
            }
        }

        if (!isGameBananaProxyTarget(target)) return globalThis.fetch(input, init);

        const timeoutController = new AbortController();
        const timeoutError = Object.assign(
            new Error(`Node connection timed out after ${nodeFallbackTimeoutMs / 1000} seconds`),
            { code: 'ETIMEDOUT' },
        );
        const timer = setTimeout(() => timeoutController.abort(timeoutError), remainingNodeTimeoutMs);
        const combinedSignal = AbortSignal.any([request.signal, timeoutController.signal]);
        try {
            if (input instanceof Request) {
                return await globalThis.fetch(new Request(input, { ...init, signal: combinedSignal }));
            }
            return await globalThis.fetch(input, { ...init, signal: combinedSignal });
        } catch (error) {
            request.signal.throwIfAborted();
            const cause = timeoutController.signal.aborted ? timeoutError : error;
            if (!isGameBananaConnectionFailure(cause)) throw error;
            console.warn('[download] Node server probe failed; retrying with Chromium:', target.hostname);
            return fetchChromiumGameBananaDownload(request);
        } finally {
            clearTimeout(timer);
        }
    };
}

export const fetchGameBananaDownload: typeof globalThis.fetch = createGameBananaDownloadFetch();
