import { promises as fs } from 'fs';
import type { FileHandle } from 'fs/promises';
import http, { type Agent, type IncomingHttpHeaders, type IncomingMessage } from 'http';
import https from 'https';
import { finished } from 'stream/promises';
import { Readable } from 'stream';
import { describeNetworkError } from './networkErrors';
import { isAllowedGameBananaDownloadHostname } from './security';
import { isSystemDownloadProxyAgent, isSystemProxyConnectionFailure } from './downloadProxyTransport';
import { fetchChromiumGameBananaDownload, isGameBananaConnectionFailure } from './gamebananaDownloadTransport';

type DownloadResponse = Readable & Pick<IncomingMessage, 'headers' | 'statusCode'>;

export type DownloadServerStatus =
    | { phase: 'selected'; server: string }
    | { phase: 'switching'; server: string; previousServer: string };

export interface DownloadTransferOptions {
    candidateUrls: readonly string[];
    destinationPath: string;
    onProgress: (downloaded: number, total: number) => void;
    onResponseFilename?: (filename: string) => void;
    connectionTimeoutMs?: number;
    mirrorConnectionTimeoutMs?: number;
    stallTimeoutMs?: number;
    signal?: AbortSignal;
    pauseSignal?: AbortSignal;
    checkpoint?: DownloadTransferCheckpoint;
    resolveRedirectCandidates?: (redirectUrl: string, signal?: AbortSignal) => Promise<readonly string[] | undefined>;
    onServerStatus?: (status: DownloadServerStatus) => void;
    agent?: Agent;
    resolveAgent?: (url: string) => Promise<Agent | undefined>;
    /** Reconnect a resumable transfer whose connection gets throttled. False disables it. */
    throttleReconnect?: ThrottleReconnectOptions | false;
    /** Monotonic clock in ms for transfer speed windows. Defaults to performance.now. */
    now?: () => number;
}

export interface ThrottleReconnectOptions {
    windowMs: number;
    /** A connection that never got this fast is not treated as throttled. */
    minPeakBytesPerSecond: number;
    /** A window below this fraction of the connection's peak counts as slow. */
    slowRatio: number;
    /** Consecutive slow windows before reconnecting. */
    slowWindows: number;
    maxReconnects: number;
    /** Skip reconnecting when at most this many bytes remain in the response. */
    minRemainingBytes?: number;
    /** Skip reconnecting when the remaining bytes can finish within this duration at current speed. */
    minRemainingMs?: number;
    /** Stop reconnecting on a server after this many consecutive reconnects fail to recover speed. */
    maxConsecutiveNonRecoveries?: number;
}

// GameBanana mirrors throttle each connection after a burst (measured: 44 MB/s
// falling to about 1.5 MB/s within 20 s) while a fresh connection, including a
// Range resume, starts fast again. So a throttled connection is resumed anew.
const DEFAULT_THROTTLE_RECONNECT: ThrottleReconnectOptions = {
    windowMs: 1_000,
    minPeakBytesPerSecond: 2 * 1024 * 1024,
    slowRatio: 0.25,
    slowWindows: 3,
    maxReconnects: 20,
    minRemainingBytes: 2 * 1024 * 1024,
    minRemainingMs: 2_000,
    maxConsecutiveNonRecoveries: 2,
};

interface ThrottleState {
    /** Highest observed window speed across connections to this server. */
    peakBytesPerSecond: number;
    /** True when the current connection was opened by a throttle reconnect. */
    isReconnect: boolean;
    /** Consecutive throttle reconnects on this server that never recovered speed. */
    consecutiveNonRecoveries: number;
    /** Set once consecutiveNonRecoveries hits the circuit-breaker limit. */
    tripped: boolean;
}

const DEFAULT_MIRROR_CONNECTION_TIMEOUT_MS = 10_000;
const MAX_NODE_FALLBACK_TIMEOUT_MS = 10_000;
const MAX_SAME_MIRROR_RESUMES = 5;

type Validator = { header: 'ETag' | 'Last-Modified'; value: string };

/** Retained only by one queued job, alongside its partial archive. */
export interface DownloadTransferCheckpoint {
    total?: number;
    validator?: Validator;
    candidateUrl?: string;
    candidateUrls?: readonly string[];
    destinationPath?: string;
}

export class DownloadSuspendedError extends Error {
    constructor() {
        super('DOWNLOAD_SUSPENDED');
        this.name = 'DownloadSuspendedError';
    }
}

export function isDownloadSuspended(error: unknown): error is DownloadSuspendedError {
    return error instanceof DownloadSuspendedError;
}

class RetryableTransferError extends Error { }
class ConnectionTimeoutError extends RetryableTransferError {
    readonly code = 'ETIMEDOUT';
}
class SystemProxyAuthError extends RetryableTransferError { }
class StreamDropError extends RetryableTransferError { }
class StallTransferError extends RetryableTransferError { }
class PartialResumeUnavailableError extends RetryableTransferError { }
class RestartTransferError extends RetryableTransferError { }
class ThrottledConnectionError extends RetryableTransferError { }
class RedirectCandidates extends Error {
    readonly urls: readonly string[];

    constructor(urls: readonly string[]) {
        super('Download route selected');
        this.urls = urls;
    }
}
class FatalDiskError extends Error {
    constructor(error: unknown) {
        super(error instanceof Error ? error.message : String(error), { cause: error });
    }
}

function cancellationError(): Error {
    return new Error('CANCELLED_BY_USER');
}

function isCancellation(error: unknown, signal?: AbortSignal): boolean {
    return signal?.aborted === true ||
        (error instanceof Error && error.message === 'CANCELLED_BY_USER');
}

function displayServerName(url: string): string {
    const hostname = new URL(url).hostname;
    return /^(filecache\d+)\.gamebanana\.com$/.exec(hostname)?.[1] ?? hostname;
}

function parseLength(value: string | undefined): number | undefined {
    if (value === undefined) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseContentRange(value: string | undefined): { start: number; end: number; total: number } | undefined {
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value ?? '');
    if (!match) return undefined;
    const [, rawStart, rawEnd, rawTotal] = match;
    const start = Number(rawStart);
    const end = Number(rawEnd);
    const total = Number(rawTotal);
    if (![start, end, total].every(Number.isSafeInteger) || start < 0 || end < start || total <= end) {
        return undefined;
    }
    return { start, end, total };
}

function parseUnsatisfiedRange(value: string | undefined): number | undefined {
    const match = /^bytes\s+\*\/(\d+)$/i.exec(value ?? '');
    if (!match) return undefined;
    const total = Number(match[1]);
    return Number.isSafeInteger(total) && total >= 0 ? total : undefined;
}

function responseValidator(headers: IncomingHttpHeaders): Validator | undefined {
    const etag = headers.etag;
    if (typeof etag === 'string' && !/^W\//i.test(etag)) {
        return { header: 'ETag', value: etag };
    }
    const modified = headers['last-modified'];
    return typeof modified === 'string'
        ? { header: 'Last-Modified', value: modified }
        : undefined;
}

function sameValidator(expected: Validator, headers: IncomingHttpHeaders): boolean {
    const actual = expected.header === 'ETag' ? headers.etag : headers['last-modified'];
    return actual === expected.value;
}

function parseContentDispositionFilename(header: string): string | undefined {
    const encoded = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
    if (encoded) {
        try {
            const decoded = decodeURIComponent(encoded[2].trim()).replace(/^"|"$/g, '');
            if (decoded) return decoded;
        } catch { /* fall through to the legacy form */ }
    }
    const legacy = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
    return legacy?.[1].trim() || undefined;
}

async function nodeResponse(
    url: string,
    headers: Record<string, string>,
    connectionTimeoutMs: number,
    signal?: AbortSignal,
    agent?: Agent,
    reportedTimeoutMs = connectionTimeoutMs,
): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(cancellationError());
            return;
        }

        const parsed = new URL(url);
        const protocol = parsed.protocol === 'https:' ? https : parsed.protocol === 'http:' ? http : undefined;
        if (!protocol) {
            reject(new Error(`Unsupported download protocol: ${parsed.protocol}`));
            return;
        }

        let settled = false;
        const finish = (error?: Error, response?: IncomingMessage) => {
            if (settled) {
                response?.destroy();
                return;
            }
            settled = true;
            clearTimeout(timeout);
            signal?.removeEventListener('abort', abort);
            if (error) {
                // A suspended job must not release the FIFO while its socket is
                // still open, including requests waiting for response headers.
                // When no socket is attached yet (e.g. a stalled proxy CONNECT
                // handshake), request.destroy() will not emit 'close', so settle
                // immediately instead of hanging past the timeout or abort.
                if (request.closed || !request.socket) {
                    request.destroy(error);
                    reject(error);
                } else {
                    request.once('close', () => reject(error));
                    request.destroy(error);
                }
            } else resolve(response!);
        };
        const abort = () => finish(cancellationError());
        const request = protocol.get(parsed, { headers, agent }, (response) => finish(undefined, response));
        const timeout = setTimeout(() => {
            finish(new ConnectionTimeoutError(
                `Download connection timed out after ${reportedTimeoutMs / 1000} seconds`,
            ));
        }, connectionTimeoutMs);
        request.on('error', (error) => {
            finish(signal?.aborted ? cancellationError() : new RetryableTransferError(describeNetworkError(error), { cause: error }));
        });
        signal?.addEventListener('abort', abort, { once: true });
    });
}

async function resolveAgentBounded(
    resolveAgent: NonNullable<DownloadTransferOptions['resolveAgent']>,
    url: string,
    timeoutMs: number,
    signal?: AbortSignal,
): Promise<Agent | undefined> {
    if (signal?.aborted) throw cancellationError();
    if (timeoutMs <= 0) return undefined;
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
            reject(cancellationError());
        };
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(undefined);
        }, timeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        Promise.resolve()
            .then(() => resolveAgent(url))
            .then(
                (resolved) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve(resolved);
                },
                (error) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(error);
                },
            );
    });
}

async function singleResponse(
    url: string,
    headers: Record<string, string>,
    connectionTimeoutMs: number,
    signal?: AbortSignal,
    agent?: Agent,
    resolveAgent?: DownloadTransferOptions['resolveAgent'],
): Promise<DownloadResponse> {
    const parsed = new URL(url);
    const started = Date.now();
    const canResolveDynamically = (!agent || isSystemDownloadProxyAgent(agent)) && resolveAgent !== undefined;
    const effectiveAgent = canResolveDynamically
        ? await resolveAgentBounded(
            resolveAgent,
            url,
            Math.min(connectionTimeoutMs, Math.max(1, Math.floor(connectionTimeoutMs / 2))),
            signal,
        )
        : agent;
    const isSystemProxy = isSystemDownloadProxyAgent(effectiveAgent);
    const canFallbackToChromium = (!effectiveAgent || isSystemProxy) &&
        parsed.protocol === 'https:' &&
        isAllowedGameBananaDownloadHostname(parsed.hostname);
    // Reserve part of the connection budget for Chromium when Node can fall back
    // so a silent direct/system-proxy timeout still retries within the same limit.
    const remainingBeforeNode = Math.max(1, connectionTimeoutMs - (Date.now() - started));
    const nodeTimeoutMs = canFallbackToChromium
        ? Math.min(Math.max(1, Math.floor(remainingBeforeNode / 2)), MAX_NODE_FALLBACK_TIMEOUT_MS)
        : remainingBeforeNode;
    try {
        const response = await nodeResponse(url, headers, nodeTimeoutMs, signal, effectiveAgent, connectionTimeoutMs);
        if (canFallbackToChromium && isSystemProxy && response.statusCode === 407) {
            response.destroy();
            await finished(response, { cleanup: true }).catch(() => undefined);
            throw new SystemProxyAuthError('System proxy requires authentication');
        }
        return response;
    } catch (error) {
        const remaining = connectionTimeoutMs - (Date.now() - started);
        const retryable = isSystemProxy
            ? (isSystemProxyConnectionFailure(error) || error instanceof SystemProxyAuthError)
            : isGameBananaConnectionFailure(error);
        if (signal?.aborted || !canFallbackToChromium || !retryable || remaining <= 0) throw error;
        console.warn(`[download] ${parsed.hostname} Node connection failed; retrying with Chromium`);
        const controller = new AbortController();
        const abort = () => controller.abort(cancellationError());
        signal?.addEventListener('abort', abort, { once: true });
        const timeout = setTimeout(() => controller.abort(new ConnectionTimeoutError(
            `Download connection timed out after ${connectionTimeoutMs / 1000} seconds`,
        )), remaining);
        try {
            const response = await fetchChromiumGameBananaDownload(new Request(url, {
                headers, redirect: 'manual', signal: controller.signal,
            }));
            const body = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
            // Cancelling before consumeResponse starts reading errors the body
            // with no listener yet. Its reader still receives the stored error.
            body.on('error', () => undefined);
            // Keep cancellation wired through the response lifetime, including
            // redirects discarded before their body is consumed.
            body.once('close', () => {
                signal?.removeEventListener('abort', abort);
                controller.abort();
            });
            return Object.assign(body, {
                statusCode: response.status,
                headers: Object.fromEntries(response.headers),
            });
        } catch (chromiumError) {
            signal?.removeEventListener('abort', abort);
            throw chromiumError;
        } finally {
            clearTimeout(timeout);
        }
    }
}

async function requestResponse(
    initialUrl: string,
    headers: Record<string, string>,
    connectionTimeoutMs: number,
    signal?: AbortSignal,
    resolveRedirectCandidates?: DownloadTransferOptions['resolveRedirectCandidates'],
    agent?: Agent,
    resolveAgent?: DownloadTransferOptions['resolveAgent'],
): Promise<DownloadResponse> {
    let url = initialUrl;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
        const response = await singleResponse(url, headers, connectionTimeoutMs, signal, agent, resolveAgent);
        if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) return response;
        const location = response.headers.location;
        response.destroy();
        await finished(response, { cleanup: true }).catch(() => undefined);
        if (!location) throw new RetryableTransferError('Download redirect did not include a location');
        if (redirects === 5) throw new RetryableTransferError('Too many download redirects');
        const redirected = new URL(location, url);
        const previous = new URL(url);
        const localTestRedirect = ['127.0.0.1', 'localhost', '::1'].includes(previous.hostname) &&
            redirected.hostname === previous.hostname &&
            ['http:', 'https:'].includes(redirected.protocol);
        const gameBananaRedirect = redirected.protocol === 'https:' &&
            isAllowedGameBananaDownloadHostname(redirected.hostname);
        if (!localTestRedirect && !gameBananaRedirect) {
            throw new RetryableTransferError(
                `Download redirect was rejected: ${redirected.protocol}//${redirected.hostname}`,
            );
        }
        const candidates = await resolveRedirectCandidates?.(redirected.toString(), signal);
        if (candidates?.length) {
            for (const candidate of candidates) {
                const parsed = new URL(candidate);
                const localCandidate = localTestRedirect && parsed.hostname === previous.hostname &&
                    ['http:', 'https:'].includes(parsed.protocol);
                if (!localCandidate && !(parsed.protocol === 'https:' &&
                    isAllowedGameBananaDownloadHostname(parsed.hostname))) {
                    throw new RetryableTransferError('Download route returned an untrusted server');
                }
            }
            throw new RedirectCandidates(candidates);
        }
        url = redirected.toString();
    }
    throw new RetryableTransferError('Too many download redirects');
}

async function fileSize(path: string): Promise<number> {
    try {
        return (await fs.stat(path)).size;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
        throw new FatalDiskError(error);
    }
}

async function writeAll(file: FileHandle, chunk: Buffer): Promise<void> {
    let offset = 0;
    while (offset < chunk.length) {
        try {
            const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset, null);
            if (bytesWritten <= 0) throw new Error('Unable to write download data');
            offset += bytesWritten;
        } catch (error) {
            throw error instanceof FatalDiskError ? error : new FatalDiskError(error);
        }
    }
}

async function consumeResponse(
    response: DownloadResponse,
    destinationPath: string,
    mode: 'a' | 'w',
    startingOffset: number,
    expectedResponseBytes: number | undefined,
    total: number | undefined,
    stallTimeoutMs: number,
    onProgress: (downloaded: number, total: number) => void,
    signal?: AbortSignal,
    throttle?: ThrottleReconnectOptions,
    // Shared by every connection to one server: a later connection can start
    // already throttled, so its own peak would hide the slowdown, and repeated
    // non-recovering reconnects must trip a per-server circuit breaker.
    throttleState: ThrottleState = {
        peakBytesPerSecond: 0,
        isReconnect: false,
        consecutiveNonRecoveries: 0,
        tripped: false,
    },
    now: () => number = () => performance.now(),
): Promise<void> {
    let file: FileHandle;
    try {
        file = await fs.open(destinationPath, mode);
    } catch (error) {
        response.destroy();
        await finished(response, { cleanup: true }).catch(() => undefined);
        throw new FatalDiskError(error);
    }

    let received = 0;
    let stallTimer: NodeJS.Timeout | undefined;
    let forcedError: Error | undefined;
    const armStallTimer = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
            forcedError = new StallTransferError(
                `Download stalled - no data received for ${stallTimeoutMs / 1000} seconds`,
            );
            response.destroy(forcedError);
        }, stallTimeoutMs);
    };
    const abort = () => {
        forcedError = cancellationError();
        response.destroy(forcedError);
    };

    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    armStallTimer();
    let transferError: Error | undefined;
    let closeError: unknown;
    let windowStart = now();
    let windowBytes = 0;
    let slowWindows = 0;
    let recoveredOnThisAttempt = !throttleState.isReconnect;
    try {
        for await (const value of response) {
            if (signal?.aborted) throw cancellationError();
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
            armStallTimer();
            await writeAll(file, chunk);
            received += chunk.length;
            onProgress(startingOffset + received, total ?? 0);
            if (!throttle || throttleState.tripped) continue;
            windowBytes += chunk.length;
            const currentTime = now();
            const elapsedMs = currentTime - windowStart;
            if (elapsedMs <= 0 || elapsedMs < throttle.windowMs) continue;
            const bytesPerSecond = (windowBytes * 1_000) / elapsedMs;
            throttleState.peakBytesPerSecond = Math.max(throttleState.peakBytesPerSecond, bytesPerSecond);
            const isSlow = throttleState.peakBytesPerSecond >= throttle.minPeakBytesPerSecond
                && bytesPerSecond < throttleState.peakBytesPerSecond * throttle.slowRatio;
            if (isSlow) {
                slowWindows += 1;
            } else {
                slowWindows = 0;
                if (throttleState.isReconnect && throttleState.peakBytesPerSecond >= throttle.minPeakBytesPerSecond) {
                    recoveredOnThisAttempt = true;
                    throttleState.consecutiveNonRecoveries = 0;
                }
            }
            windowStart = currentTime;
            windowBytes = 0;
            if (slowWindows >= throttle.slowWindows) {
                const remainingBytes = expectedResponseBytes !== undefined
                    ? expectedResponseBytes - received
                    : undefined;
                const minRemainingBytes = throttle.minRemainingBytes ?? DEFAULT_THROTTLE_RECONNECT.minRemainingBytes!;
                const minRemainingMs = throttle.minRemainingMs ?? DEFAULT_THROTTLE_RECONNECT.minRemainingMs!;
                const finishableSoon = remainingBytes !== undefined && (
                    remainingBytes <= 0
                    || remainingBytes <= minRemainingBytes
                    || (bytesPerSecond > 0 && (remainingBytes * 1_000) / bytesPerSecond <= minRemainingMs)
                );
                if (finishableSoon) {
                    slowWindows = 0;
                    continue;
                }
                if (!recoveredOnThisAttempt) {
                    throttleState.consecutiveNonRecoveries += 1;
                    const maxNonRecoveries = throttle.maxConsecutiveNonRecoveries
                        ?? DEFAULT_THROTTLE_RECONNECT.maxConsecutiveNonRecoveries!;
                    if (throttleState.consecutiveNonRecoveries >= maxNonRecoveries) {
                        throttleState.tripped = true;
                        slowWindows = 0;
                        continue;
                    }
                }
                throw new ThrottledConnectionError('Download connection was throttled; reconnecting');
            }
        }
        if (signal?.aborted) throw cancellationError();
        if (!response.readableEnded) {
            throw new StreamDropError('Download response ended before the full body was received');
        }
        if (expectedResponseBytes !== undefined && received !== expectedResponseBytes) {
            throw new StreamDropError(
                `Download response was incomplete: expected ${expectedResponseBytes} bytes, received ${received}`,
            );
        }
    } catch (error) {
        if (forcedError) transferError = forcedError;
        else if (isCancellation(error, signal)) transferError = cancellationError();
        else if (error instanceof FatalDiskError || error instanceof RetryableTransferError) transferError = error;
        else transferError = new StreamDropError(error instanceof Error ? error.message : String(error));
    } finally {
        if (stallTimer) clearTimeout(stallTimer);
        signal?.removeEventListener('abort', abort);
        response.destroy();
        await finished(response, { cleanup: true }).catch(() => undefined);
        try {
            await file.close();
        } catch (error) {
            closeError = error;
        }
    }
    if (closeError) throw new FatalDiskError(closeError);
    if (transferError) throw transferError;
}

async function attemptCandidate(
    url: string,
    destinationPath: string,
    state: DownloadTransferCheckpoint,
    options: Pick<DownloadTransferOptions,
        'onProgress' | 'onResponseFilename' | 'connectionTimeoutMs' | 'stallTimeoutMs' | 'signal' |
        'resolveRedirectCandidates' | 'agent' | 'resolveAgent' | 'throttleReconnect' | 'now'> & { throttleState?: ThrottleState },
    onAccepted?: () => void,
    requirePartial = false,
): Promise<void> {
    const offset = await fileSize(destinationPath);
    if (offset > 0 && !state.validator) {
        throw new RestartTransferError('Cannot safely resume without a stable server validator');
    }

    const headers: Record<string, string> = { 'Accept-Encoding': 'identity' };
    if (offset > 0) {
        headers.Range = `bytes=${offset}-`;
        headers['If-Range'] = state.validator!.value;
    }
    const response = await requestResponse(
        url,
        headers,
        options.connectionTimeoutMs!,
        options.signal,
        options.resolveRedirectCandidates,
        options.agent,
        options.resolveAgent,
    );
    const disposition = response.headers['content-disposition'];
    if (typeof disposition === 'string') {
        const filename = parseContentDispositionFilename(disposition);
        if (filename) options.onResponseFilename?.(filename);
    }

    if (offset > 0 && response.statusCode === 416) {
        const total = parseUnsatisfiedRange(response.headers['content-range']);
        response.destroy();
        await finished(response, { cleanup: true }).catch(() => undefined);
        if (total === offset && total === state.total && sameValidator(state.validator!, response.headers)) return;
        throw new RestartTransferError('Download server rejected the resume offset');
    }

    let mode: 'a' | 'w';
    let startingOffset: number;
    let expectedResponseBytes: number | undefined;
    let total: number | undefined;
    if (offset > 0 && response.statusCode === 206) {
        const range = parseContentRange(response.headers['content-range']);
        const contentLength = parseLength(response.headers['content-length']);
        if (!range || range.start !== offset ||
            (state.total !== undefined && range.total !== state.total) ||
            !sameValidator(state.validator!, response.headers) ||
            (contentLength !== undefined && contentLength !== range.end - range.start + 1)) {
            response.destroy();
            await finished(response, { cleanup: true }).catch(() => undefined);
            throw new RestartTransferError('Download server returned an incompatible resume response');
        }
        mode = 'a';
        startingOffset = offset;
        expectedResponseBytes = range.end - range.start + 1;
        total = range.total;
    } else if (response.statusCode === 200) {
        if (offset > 0 && requirePartial) {
            response.destroy();
            await finished(response, { cleanup: true }).catch(() => undefined);
            throw new PartialResumeUnavailableError('Download server ignored Range and returned a full response');
        }
        // A full response to a Range request means the server ignored Range or
        // rejected If-Range. Truncate before consuming it so bytes never mix.
        mode = 'w';
        startingOffset = 0;
        expectedResponseBytes = parseLength(response.headers['content-length']);
        total = expectedResponseBytes;
        state.validator = responseValidator(response.headers);
        if (offset > 0) options.onProgress(0, total ?? 0);
    } else {
        response.destroy();
        await finished(response, { cleanup: true }).catch(() => undefined);
        throw new RetryableTransferError(`Download failed with status ${response.statusCode}`);
    }

    state.total = total;
    if (mode === 'a') state.validator = state.validator ?? responseValidator(response.headers);
    onAccepted?.();
    // Reconnecting resumes with Range, so it needs a validator, and never
    // follows a response where the server already ignored Range or advertised
    // that it does not accept range requests.
    const acceptRangesNone = response.headers['accept-ranges']?.trim().toLowerCase() === 'none';
    const throttle = options.throttleReconnect
        && state.validator
        && (mode === 'a' || (offset === 0 && !acceptRangesNone))
        ? options.throttleReconnect
        : undefined;
    await consumeResponse(
        response,
        destinationPath,
        mode,
        startingOffset,
        expectedResponseBytes,
        total,
        options.stallTimeoutMs!,
        options.onProgress,
        options.signal,
        throttle,
        options.throttleState,
        options.now,
    );

    const completedSize = await fileSize(destinationPath);
    if (total !== undefined && completedSize !== total) {
        throw new StreamDropError(
            `Download incomplete: expected ${total} bytes, received ${completedSize}`,
        );
    }
}

async function removePartial(destinationPath: string): Promise<void> {
    await fs.unlink(destinationPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
    });
}

export async function downloadTransfer(options: DownloadTransferOptions): Promise<void> {
    const {
        candidateUrls,
        destinationPath,
        signal,
        pauseSignal,
        checkpoint,
        onServerStatus,
        connectionTimeoutMs = 30_000,
        mirrorConnectionTimeoutMs = DEFAULT_MIRROR_CONNECTION_TIMEOUT_MS,
        stallTimeoutMs = 60_000,
        throttleReconnect = DEFAULT_THROTTLE_RECONNECT,
    } = options;
    if (candidateUrls.length === 0) throw new Error('No download servers available');

    const state: DownloadTransferCheckpoint = checkpoint ?? {};
    if (state.destinationPath !== undefined && state.destinationPath !== destinationPath) {
        throw new Error('Download checkpoint belongs to a different destination');
    }
    if (state.destinationPath === undefined) {
        // A partial without its in-memory checkpoint has no trusted identity.
        await removePartial(destinationPath);
        state.destinationPath = destinationPath;
    }
    const interruptedSignal = signal && pauseSignal
        ? AbortSignal.any([signal, pauseSignal])
        : signal ?? pauseSignal;
    const resetState = () => {
        state.total = undefined;
        state.validator = undefined;
    };
    const checkInterruption = async () => {
        if (signal?.aborted) {
            await removePartial(destinationPath).catch(() => undefined);
            resetState();
            throw cancellationError();
        }
        if (pauseSignal?.aborted) throw new DownloadSuspendedError();
    };
    let lastError: Error | undefined;
    let previousServer: string | undefined;

    const deferredFullRestartUrls: string[] = [];
    const runCandidate = async (
        url: string,
        server: string,
        candidateConnectionTimeoutMs: number,
        allowSameMirrorStallRetry: boolean,
        requirePartialOnFirstAttempt: boolean,
        allowDeferFullRestart: boolean,
    ): Promise<void> => {
        const throttleState: ThrottleState = {
            peakBytesPerSecond: 0,
            isReconnect: false,
            consecutiveNonRecoveries: 0,
            tripped: false,
        };
        let safeRestarts = 0;
        let sameMirrorResumes = 0;
        let throttleReconnects = 0;
        let selectedEmitted = previousServer === undefined;
        for (; ;) {
            const offsetBefore = await fileSize(destinationPath);
            // Keep the partial file intact on a 200 response while retrying the same
            // mirror or while other mirrors remain untested for a 206 resume.
            const requirePartial = sameMirrorResumes > 0 || throttleReconnects > 0 || requirePartialOnFirstAttempt;
            try {
                await attemptCandidate(url, destinationPath, state, {
                    ...options,
                    signal: interruptedSignal,
                    connectionTimeoutMs: candidateConnectionTimeoutMs,
                    stallTimeoutMs,
                    throttleState,
                    throttleReconnect: !throttleState.tripped
                        && throttleReconnects < (throttleReconnect ? throttleReconnect.maxReconnects : 0)
                        ? throttleReconnect
                        : false,
                }, selectedEmitted ? undefined : () => {
                    selectedEmitted = true;
                    onServerStatus?.({ phase: 'selected', server });
                }, requirePartial);
                return;
            } catch (error) {
                await checkInterruption();
                if (error instanceof ThrottledConnectionError) {
                    throttleReconnects += 1;
                    throttleState.isReconnect = true;
                    continue;
                }
                // One bounded retry lets a candidate that cannot safely resume use
                // a clean full request instead of being skipped outright.
                if (error instanceof RestartTransferError && safeRestarts === 0) {
                    safeRestarts += 1;
                    throttleState.isReconnect = false;
                    await removePartial(destinationPath).catch((cleanupError) => {
                        throw new FatalDiskError(cleanupError);
                    });
                    resetState();
                    options.onProgress(0, 0);
                    continue;
                }
                const canRetrySameMirror =
                    error instanceof StreamDropError ||
                    (error instanceof StallTransferError && allowSameMirrorStallRetry);
                if (canRetrySameMirror && state.validator && sameMirrorResumes < MAX_SAME_MIRROR_RESUMES) {
                    const offsetAfter = await fileSize(destinationPath);
                    if (offsetAfter > offsetBefore) {
                        sameMirrorResumes += 1;
                        console.warn(
                            `[download] ${server} dropped at ${offsetAfter} bytes; retrying Range resume (${sameMirrorResumes}/${MAX_SAME_MIRROR_RESUMES})`,
                        );
                        continue;
                    }
                }
                if (allowDeferFullRestart && error instanceof PartialResumeUnavailableError) {
                    if (!deferredFullRestartUrls.includes(url)) deferredFullRestartUrls.push(url);
                }
                throw error;
            }
        }
    };

    const urls = [...new Set(state.candidateUrls ?? candidateUrls)];
    const firstIndex = Math.max(0, state.candidateUrl ? urls.indexOf(state.candidateUrl) : 0);
    let routeChanges = 0;
    for (let index = firstIndex; index < urls.length; index += 1) {
        await checkInterruption();
        const url = urls[index];
        state.candidateUrl = url;
        const server = displayServerName(url);
        const isLastCandidate = index === urls.length - 1;
        // Only the last candidate is a route GameBanana itself vouched for. The
        // rest are speculative mirrors, so a dead one must not eat the full budget.
        const candidateConnectionTimeoutMs = isLastCandidate
            ? connectionTimeoutMs
            : Math.min(connectionTimeoutMs, mirrorConnectionTimeoutMs);
        if (previousServer === undefined) onServerStatus?.({ phase: 'selected', server });
        else onServerStatus?.({ phase: 'switching', server, previousServer });

        try {
            await runCandidate(url, server, candidateConnectionTimeoutMs, isLastCandidate, !isLastCandidate, true);
            return;
        } catch (error) {
            await checkInterruption();
            if (error instanceof RedirectCandidates) {
                if (++routeChanges > 10) {
                    lastError = new Error('Too many download route changes');
                    break;
                }
                const routes = [...new Set([...error.urls, ...urls.slice(index + 1)])];
                urls.splice(index, urls.length - index, ...routes);
                state.candidateUrls = [...urls];
                index -= 1;
                continue;
            }
            if (isCancellation(error, signal)) {
                await removePartial(destinationPath).catch(() => undefined);
                resetState();
                throw cancellationError();
            }
            if (error instanceof FatalDiskError) {
                await removePartial(destinationPath).catch(() => undefined);
                throw error.cause instanceof Error ? error.cause : error;
            }
            if (error instanceof RestartTransferError) {
                await removePartial(destinationPath).catch((cleanupError) => {
                    throw new FatalDiskError(cleanupError);
                });
                resetState();
                options.onProgress(0, 0);
            }
            lastError = error instanceof Error ? error : new Error(String(error));
            console.warn(`[download] ${server} failed: ${lastError.message}`);
            previousServer = server;
        }
    }

    // If a fallback mirror returned 200 earlier, we deferred it while trying later
    // mirrors for 206. If none could resume, restart cleanly from that mirror.
    if (deferredFullRestartUrls.length > 0) {
        await checkInterruption();
        await removePartial(destinationPath);
        resetState();
        options.onProgress(0, 0);
        for (const url of deferredFullRestartUrls) {
            await checkInterruption();
            state.candidateUrl = url;
            const server = displayServerName(url);
            if (previousServer === undefined) onServerStatus?.({ phase: 'selected', server });
            else onServerStatus?.({ phase: 'switching', server, previousServer });
            try {
                await runCandidate(url, server, connectionTimeoutMs, true, false, false);
                return;
            } catch (error) {
                await checkInterruption();
                if (isCancellation(error, signal)) {
                    await removePartial(destinationPath).catch(() => undefined);
                    resetState();
                    throw cancellationError();
                }
                if (error instanceof FatalDiskError) {
                    await removePartial(destinationPath).catch(() => undefined);
                    throw error.cause instanceof Error ? error.cause : error;
                }
                if (error instanceof RestartTransferError) {
                    await removePartial(destinationPath).catch((cleanupError) => {
                        throw new FatalDiskError(cleanupError);
                    });
                    resetState();
                    options.onProgress(0, 0);
                }
                lastError = error instanceof Error ? error : new Error(String(error));
                console.warn(`[download] ${server} failed: ${lastError.message}`);
                previousServer = server;
            }
        }
    }

    await removePartial(destinationPath).catch(() => undefined);
    resetState();
    throw lastError ?? new Error('Download failed');
}
