import type { GameBananaFileServerDiagnostics } from '../../../src/types/electron';
import { gamebananaRateLimiter } from './rateLimiter';
import { createGameBananaDownloadFetch } from './gamebananaDownloadProxy';

const FILESERVERS_URL = 'https://gamebanana.com/apiv11/Util/Fileservers?_nPage=1';
const GRIMOIRE_FILES_URL =
    'https://gamebanana.com/apiv11/Tool/22583?_csvProperties=_aFiles';
const DEFAULT_CACHE_TTL_MS = 12 * 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_TIMEOUT_MS = 6_000;
const DEFAULT_PROBE_BYTES = 256 * 1024;
const PROBE_COUNT = 3;
const FILESERVER_NAME_PATTERN = /^filecache\d+$/;
const FILESERVER_HOST_PATTERN = /^filecache\d+\.gamebanana\.com$/;

type FetchLike = typeof globalThis.fetch;

export interface GameBananaFileServerSelector {
    resetRouting(): void;
    getCandidates(
        canonicalUrl: string,
        signal?: AbortSignal,
        assignedHost?: string,
        chosenServer?: string | null,
    ): Promise<string[]>;
    getDiagnostics(signal?: AbortSignal): Promise<GameBananaFileServerDiagnostics>;
    refreshCache(signal?: AbortSignal): Promise<GameBananaFileServerDiagnostics>;
    testServers(
        signal?: AbortSignal,
        chosenServer?: string | null,
    ): Promise<GameBananaFileServerDiagnostics>;
}

export interface GameBananaFileServerSelectorDependencies {
    fetchImpl: FetchLike;
    now: () => number;
    cacheTtlMs: number;
    requestTimeoutMs: number;
    probeTimeoutMs: number;
    probeBytes: number;
    probeCandidate: (url: string, signal?: AbortSignal) => Promise<number | null>;
}

interface DirectoryServer {
    name: string;
    tenMinuteRate: number;
}

interface CachedDirectory {
    fetchedAt: number;
    expiresAt: number;
    servers: DirectoryServer[];
    availableServers: number;
    totalServers: number;
}

interface LocalProbeSnapshot {
    testedAt: number;
    results: Array<{ server: string; bytesPerSecond: number | null }>;
    preferredServer: string | null;
}

export function isCanonicalGameBananaFilesUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return (
            url.protocol === 'https:' &&
            url.hostname === 'files.gamebanana.com' &&
            url.port === '' &&
            url.username === '' &&
            url.password === ''
        );
    } catch {
        return false;
    }
}

function normalizedCanonicalUrl(value: string): URL {
    if (!isCanonicalGameBananaFilesUrl(value)) {
        throw new TypeError('Expected a credential-free HTTPS files.gamebanana.com URL');
    }
    const url = new URL(value);
    url.hash = '';
    return url;
}

function directUrl(serverName: string, source: URL): string {
    const result = new URL(`https://${serverName}.gamebanana.com`);
    result.pathname = source.pathname;
    result.search = source.search;
    return result.toString();
}

function candidateUrls(order: string[], assignedName: string | null, source: URL): string[] {
    const names = assignedName && !order.includes(assignedName) ? [...order, assignedName] : order;
    return [...names.map((name) => directUrl(name, source)), source.toString()];
}

function gameBananaDownloadUrl(value: unknown): URL | null {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:'
            && url.hostname === 'gamebanana.com'
            && /^\/dl\/\d+$/.test(url.pathname)
            && !url.username
            && !url.password
            ? url
            : null;
    } catch {
        return null;
    }
}

async function resolveTestSource(
    dependencies: Pick<GameBananaFileServerSelectorDependencies, 'fetchImpl' | 'requestTimeoutMs'>,
    signal?: AbortSignal,
): Promise<{ url: string; assignedHost?: string }> {
    throwIfAborted(signal);
    const { response: filesResponse, payload: filesPayload } = await boundedJsonFetch(
        dependencies,
        GRIMOIRE_FILES_URL,
        {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        },
        signal,
    );
    if (!filesResponse.ok) {
        throw new Error(`Grimoire file list returned HTTP ${filesResponse.status}`);
    }

    const payload = asRecord(filesPayload);
    const files = Array.isArray(payload?._aFiles) ? payload._aFiles : [];
    const currentFile = files
        .map((value) => asRecord(value))
        .filter((value): value is Record<string, unknown> => value !== null)
        .filter((value) => value._bIsArchived !== true)
        .map((value) => ({
            downloadUrl: gameBananaDownloadUrl(value._sDownloadUrl),
            addedAt: typeof value._tsDateAdded === 'number' ? value._tsDateAdded : 0,
        }))
        .filter((value): value is { downloadUrl: URL; addedAt: number } => value.downloadUrl !== null)
        .sort((left, right) => right.addedAt - left.addedAt)[0];
    if (!currentFile) throw new Error('GameBanana returned no current Grimoire download');

    const redirectResponse = await boundedFetch(dependencies, currentFile.downloadUrl, {
        method: 'HEAD',
        credentials: 'omit',
        redirect: 'manual',
    }, signal);
    if (![301, 302, 303, 307, 308].includes(redirectResponse.status)) {
        throw new Error(`Grimoire download route returned HTTP ${redirectResponse.status}`);
    }
    const location = redirectResponse.headers.get('Location');
    if (!location) throw new Error('Grimoire download route returned no location');

    const source = new URL(location, currentFile.downloadUrl);
    const assignedHost = FILESERVER_HOST_PATTERN.test(source.hostname) ? source.hostname : undefined;
    if (assignedHost) {
        source.hostname = 'files.gamebanana.com';
    }
    return { url: normalizedCanonicalUrl(source.toString()).toString(), assignedHost };
}

function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

interface ParsedDirectory {
    servers: DirectoryServer[];
    availableServers: number;
    totalServers: number;
}

function parseDirectory(payload: unknown): ParsedDirectory {
    const root = asRecord(payload);
    const records = root?._aRecords;
    if (!Array.isArray(records)) {
        return { servers: [], availableServers: 0, totalServers: 0 };
    }

    const servers: DirectoryServer[] = [];
    let availableServers = 0;
    let totalServers = 0;
    for (const value of records) {
        const record = asRecord(value);
        if (!record || typeof record._sDomain !== 'string') continue;
        if (!FILESERVER_NAME_PATTERN.test(record._sDomain)) continue;
        if (record._sState === 'terminated') continue;
        totalServers += 1;
        if (record._sState !== 'up') continue;
        availableServers += 1;

        const stats = asRecord(record._aStats);
        const tenMinutes = asRecord(stats?._a10min);
        const rate = tenMinutes?._fRate;
        if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) continue;
        servers.push({ name: record._sDomain, tenMinuteRate: rate });
    }

    return {
        servers: servers.sort(
            (left, right) =>
                right.tenMinuteRate - left.tenMinuteRate || left.name.localeCompare(right.name),
        ),
        availableServers,
        totalServers,
    };
}

function throwIfAborted(signal?: AbortSignal): void {
    if (!signal?.aborted) return;
    throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
}

async function boundedFetch(
    dependencies: Pick<GameBananaFileServerSelectorDependencies, 'fetchImpl' | 'requestTimeoutMs'>,
    input: string | URL | Request,
    init: RequestInit,
    signal?: AbortSignal,
): Promise<Response> {
    throwIfAborted(signal);
    await gamebananaRateLimiter.acquire();
    throwIfAborted(signal);
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(), dependencies.requestTimeoutMs);
    try {
        return await dependencies.fetchImpl(input, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

async function boundedJsonFetch(
    dependencies: Pick<GameBananaFileServerSelectorDependencies, 'fetchImpl' | 'requestTimeoutMs'>,
    input: string | URL | Request,
    init: RequestInit,
    signal?: AbortSignal,
): Promise<{ response: Response; payload?: unknown }> {
    throwIfAborted(signal);
    await gamebananaRateLimiter.acquire();
    throwIfAborted(signal);
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(), dependencies.requestTimeoutMs);
    try {
        const response = await dependencies.fetchImpl(input, {
            ...init,
            signal: controller.signal,
        });
        const payload = response.ok ? await response.json() : undefined;
        return { response, payload };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}

function waitForWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    throwIfAborted(signal);
    return new Promise<T>((resolve, reject) => {
        const abort = () => {
            cleanup();
            reject(signal.reason ?? new DOMException('The operation was aborted', 'AbortError'));
        };
        const cleanup = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        promise.then(
            (value) => {
                cleanup();
                resolve(value);
            },
            (error: unknown) => {
                cleanup();
                reject(error);
            },
        );
    });
}

function probeRangeBytes(value: string | null, maximum: number): number | null {
    const match = /^bytes\s+0-(\d+)\/(?:\d+|\*)$/i.exec(value ?? '');
    if (!match) return null;
    const end = Number(match[1]);
    const bytes = end + 1;
    return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= maximum ? bytes : null;
}

async function readBoundedBody(response: Response, maximum: number): Promise<number | null> {
    const reader = response.body?.getReader();
    if (!reader) return null;
    let bytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return bytes;
            bytes += value.byteLength;
            if (bytes > maximum) {
                await reader.cancel();
                return null;
            }
        }
    } finally {
        reader.releaseLock();
    }
}

async function probeWithRange(
    url: string,
    signal: AbortSignal | undefined,
    dependencies: Pick<
        GameBananaFileServerSelectorDependencies,
        'fetchImpl' | 'now' | 'probeTimeoutMs' | 'probeBytes'
    >,
): Promise<number | null> {
    throwIfAborted(signal);
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), dependencies.probeTimeoutMs);
    const startedAt = dependencies.now();

    try {
        const response = await dependencies.fetchImpl(url, {
            method: 'GET',
            headers: { Range: `bytes=0-${dependencies.probeBytes - 1}` },
            credentials: 'omit',
            redirect: 'manual',
            signal: controller.signal,
        });
        if (response.status !== 206) {
            await response.body?.cancel();
            return null;
        }

        const expectedBytes = probeRangeBytes(
            response.headers.get('Content-Range'),
            dependencies.probeBytes,
        );
        const rawContentLength = response.headers.get('Content-Length');
        const contentLength = rawContentLength === null ? null : Number(rawContentLength);
        if (
            expectedBytes === null ||
            (contentLength !== null &&
                (!Number.isSafeInteger(contentLength) || contentLength !== expectedBytes))
        ) {
            await response.body?.cancel();
            return null;
        }

        const bytes = await readBoundedBody(response, dependencies.probeBytes);
        const elapsedMs = dependencies.now() - startedAt;
        if (bytes === null || bytes !== expectedBytes || elapsedMs <= 0) return null;
        return (bytes * 1_000) / elapsedMs;
    } catch {
        throwIfAborted(signal);
        return null;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

export function createGameBananaFileServerSelector(
    overrides: Partial<GameBananaFileServerSelectorDependencies> = {},
): GameBananaFileServerSelector {
    const probeTimeoutMs = overrides.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const baseDependencies = {
        fetchImpl:
            overrides.fetchImpl ??
            createGameBananaDownloadFetch(
                Math.min(3_000, Math.max(1, Math.floor(probeTimeoutMs / 2))),
            ),
        now: overrides.now ?? Date.now,
        cacheTtlMs: overrides.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
        requestTimeoutMs: overrides.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        probeTimeoutMs,
        probeBytes: overrides.probeBytes ?? DEFAULT_PROBE_BYTES,
    };
    const probeCandidate =
        overrides.probeCandidate ??
        ((url: string, signal?: AbortSignal) => probeWithRange(url, signal, baseDependencies));
    let cachedDirectory: CachedDirectory | null = null;
    let cachedOrder: string[] | null = null;
    let directoryStatus: GameBananaFileServerDiagnostics['status'] = 'unavailable';
    let directoryError: string | undefined;
    let lastLocalProbe: LocalProbeSnapshot | null = null;
    let refreshInFlight: Promise<GameBananaFileServerDiagnostics> | null = null;
    let testInFlight: Promise<GameBananaFileServerDiagnostics> | null = null;
    let routingGeneration = 0;
    let proxyGeneration = 0;

    async function getDirectory(signal?: AbortSignal, force = false): Promise<DirectoryServer[]> {
        if (!force && cachedDirectory && baseDependencies.now() < cachedDirectory.expiresAt) {
            return cachedDirectory.servers;
        }

        throwIfAborted(signal);
        try {
            const { response, payload } = await boundedJsonFetch(baseDependencies, FILESERVERS_URL, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                credentials: 'omit',
                redirect: 'error',
            }, signal);
            if (!response.ok) throw new Error(`Fileserver directory returned HTTP ${response.status}`);
            const directory = parseDirectory(payload);
            const fetchedAt = baseDependencies.now();
            cachedDirectory = {
                fetchedAt,
                expiresAt: fetchedAt + baseDependencies.cacheTtlMs,
                ...directory,
            };
            cachedOrder = null;
            routingGeneration += 1;
            directoryStatus =
                directory.availableServers > 0 &&
                directory.availableServers === directory.totalServers &&
                directory.servers.length === directory.availableServers
                    ? 'healthy'
                    : 'degraded';
            directoryError = undefined;
            return directory.servers;
        } catch (error) {
            throwIfAborted(signal);
            directoryError = error instanceof Error ? error.message : 'Directory refresh failed';
            if (cachedDirectory) {
                directoryStatus = 'degraded';
                return cachedDirectory.servers;
            }
            directoryStatus = 'unavailable';
            throw error;
        }
    }

    function diagnosticsSnapshot(): GameBananaFileServerDiagnostics {
        return {
            status: directoryStatus,
            availableServers: cachedDirectory?.availableServers ?? 0,
            totalServers: cachedDirectory?.totalServers ?? 0,
            ...(cachedDirectory
                ? {
                      directoryCheckedAt: cachedDirectory.fetchedAt,
                      directoryExpiresAt: cachedDirectory.expiresAt,
                  }
                : {}),
            ...(lastLocalProbe?.preferredServer
                ? { preferredServer: lastLocalProbe.preferredServer }
                : {}),
            servers: (cachedDirectory?.servers.map(({ name }) => name) ?? []).sort((left, right) =>
                left.localeCompare(right, undefined, { numeric: true }),
            ),
            needsProbe: cachedOrder === null,
            ...(lastLocalProbe ? { localProbeCheckedAt: lastLocalProbe.testedAt } : {}),
            testedServers:
                lastLocalProbe?.results.map((result) => ({
                    server: result.server,
                    ...(result.bytesPerSecond === null
                        ? {}
                        : { bytesPerSecond: result.bytesPerSecond }),
                    available: result.bytesPerSecond !== null,
                })) ?? [],
            ...(directoryError ? { error: directoryError } : {}),
        };
    }

    async function getCandidates(
        canonicalUrl: string,
        signal?: AbortSignal,
        assignedHost?: string,
        chosenServer?: string | null,
    ): Promise<string[]> {
        const source = normalizedCanonicalUrl(canonicalUrl);
        const assignedName =
            assignedHost && FILESERVER_HOST_PATTERN.test(assignedHost)
                ? assignedHost.slice(0, assignedHost.indexOf('.'))
                : null;
        // A user-chosen mirror skips the probe. It may not host this file, so
        // GameBanana's assigned mirror and its own route stay as fallbacks.
        if (chosenServer && FILESERVER_NAME_PATTERN.test(chosenServer)) {
            return candidateUrls([chosenServer], assignedName, source);
        }
        if (refreshInFlight) {
            await waitForWithSignal(refreshInFlight, signal);
            throwIfAborted(signal);
        }
        let servers: DirectoryServer[];
        try {
            servers = await getDirectory(signal);
        } catch {
            throwIfAborted(signal);
            return candidateUrls([], assignedName, source);
        }
        if (servers.length === 0) return candidateUrls([], assignedName, source);
        if (cachedOrder && cachedOrder.length > 0) return candidateUrls(cachedOrder, assignedName, source);
        const probeGeneration = routingGeneration;

        // GameBanana hosts a file on only some mirrors. The one it redirected to
        // is known to have it, so it takes a probe slot ahead of the busiest mirrors.
        const assigned = assignedName
            ? (servers.find(({ name }) => name === assignedName) ?? {
                  name: assignedName,
                  tenMinuteRate: 0,
              })
            : null;
        const probed = (
            assigned ? [assigned, ...servers.filter(({ name }) => name !== assigned.name)] : servers
        ).slice(0, PROBE_COUNT);
        const probes = await Promise.all(
            probed.map(async (server) => {
                try {
                    const bytesPerSecond = await probeCandidate(directUrl(server.name, source), signal);
                    return { server, bytesPerSecond };
                } catch {
                    return { server, bytesPerSecond: null };
                }
            }),
        );
        throwIfAborted(signal);

        // Mirrors that failed the probe (404 for this file, unreachable, too slow)
        // are dropped, not queued as fallbacks: each one would cost a connection
        // timeout before the download reached a server that works.
        const measured = probes
            .filter(
                (probe): probe is { server: DirectoryServer; bytesPerSecond: number } =>
                    typeof probe.bytesPerSecond === 'number' &&
                    Number.isFinite(probe.bytesPerSecond) &&
                    probe.bytesPerSecond > 0,
            )
            .sort(
                (left, right) =>
                    right.bytesPerSecond - left.bytesPerSecond ||
                    right.server.tenMinuteRate - left.server.tenMinuteRate,
            )
            .map(({ server }) => server);
        if (routingGeneration === probeGeneration) {
            cachedOrder = measured.length > 0 ? measured.map(({ name }) => name) : null;
            lastLocalProbe = {
                testedAt: baseDependencies.now(),
                results: probes.map(({ server, bytesPerSecond }) => ({
                    server: server.name,
                    bytesPerSecond,
                })),
                preferredServer: measured[0]?.name ?? null,
            };
        }

        return candidateUrls(
            measured.map(({ name }) => name),
            assignedName,
            source,
        );
    }

    return {
        resetRouting() {
            cachedOrder = null;
            lastLocalProbe = null;
            routingGeneration += 1;
            proxyGeneration += 1;
        },
        getCandidates,
        testServers(
            signal?: AbortSignal,
            chosenServer?: string | null,
        ): Promise<GameBananaFileServerDiagnostics> {
            if (testInFlight) return testInFlight;
            testInFlight = (async () => {
                const initialGeneration = proxyGeneration;
                const source = await resolveTestSource(baseDependencies, signal);
                if (proxyGeneration !== initialGeneration) throw new Error('Download route changed during server testing');
                const previousProbe = lastLocalProbe;
                const previousOrder = cachedOrder ? [...cachedOrder] : null;
                cachedOrder = null;
                routingGeneration += 1;
                await getCandidates(source.url, signal, source.assignedHost);
                if (proxyGeneration !== initialGeneration) throw new Error('Download route changed during server testing');
                const completedProbe = lastLocalProbe;
                if (!completedProbe || completedProbe === previousProbe) {
                    cachedOrder = previousOrder;
                    routingGeneration += 1;
                    throw new Error('No download servers available to test');
                }
                if (!completedProbe.results.some((result) => result.bytesPerSecond !== null)) {
                    cachedOrder = previousOrder;
                    lastLocalProbe = previousProbe;
                    routingGeneration += 1;
                    throw new Error('No download servers passed the speed test');
                }
                // A chosen mirror outside the automatic top three is measured too,
                // so the card can show its speed. It does not change the ranking.
                if (
                    chosenServer
                    && FILESERVER_NAME_PATTERN.test(chosenServer)
                    && !completedProbe.results.some(({ server }) => server === chosenServer)
                ) {
                    let bytesPerSecond: number | null;
                    try {
                        bytesPerSecond = await probeCandidate(
                            directUrl(chosenServer, new URL(source.url)),
                            signal,
                        );
                    } catch {
                        throwIfAborted(signal);
                        bytesPerSecond = null;
                    }
                    if (proxyGeneration !== initialGeneration) {
                        throw new Error('Download route changed during server testing');
                    }
                    if (lastLocalProbe === completedProbe) {
                        lastLocalProbe = {
                            ...completedProbe,
                            results: [...completedProbe.results, { server: chosenServer, bytesPerSecond }],
                        };
                    }
                }
                return diagnosticsSnapshot();
            })().finally(() => {
                testInFlight = null;
            });
            return testInFlight;
        },
        async getDiagnostics(signal?: AbortSignal): Promise<GameBananaFileServerDiagnostics> {
            try {
                await getDirectory(signal);
            } catch {
                throwIfAborted(signal);
            }
            return diagnosticsSnapshot();
        },
        refreshCache(signal?: AbortSignal): Promise<GameBananaFileServerDiagnostics> {
            if (refreshInFlight) return refreshInFlight;
            cachedOrder = null;
            routingGeneration += 1;
            refreshInFlight = (async () => {
                try {
                    await getDirectory(signal, true);
                } catch {
                    throwIfAborted(signal);
                }
                return diagnosticsSnapshot();
            })().finally(() => {
                refreshInFlight = null;
            });
            return refreshInFlight;
        },
    };
}

export const gameBananaFileServerSelector = createGameBananaFileServerSelector();
