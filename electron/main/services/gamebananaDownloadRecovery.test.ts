import { promises as fsPromises } from 'fs';
import { createServer, request as httpRequest, type Server } from 'http';
import https from 'https';
import net, { type Socket } from 'net';
import { mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    root: '',
    request: vi.fn(),
    resolveProxy: vi.fn(async (_url: string) => 'DIRECT'),
}));
vi.mock('electron', () => ({
    app: { getPath: () => harness.root },
    net: { request: harness.request },
    session: { defaultSession: { resolveProxy: harness.resolveProxy } },
}));

import { downloadTransfer, DownloadSuspendedError, type DownloadTransferCheckpoint } from './downloadTransfer';
import { fetchThroughDownloadProxy } from './downloadProxyTransport';
import { createGameBananaDownloadFetch, fetchGameBananaDownload, getGameBananaDownloadProxyAgent, saveGameBananaDownloadProxyConfig } from './gamebananaDownloadProxy';
import { createGameBananaFileServerSelector } from './gamebananaFileServers';

let server: Server;
let fixtureUrl: string;
const payload = Buffer.from('archive bytes recovered through Chromium');
const route = 'https://gamebanana.com/dl/123';
const mirror = 'https://filecache20.gamebanana.com/mods/fixture.zip';
let requests: Array<{ url: string; headers: Record<string, string | string[]> }>;
let redirectTarget: string | undefined;
let responseStatus: number;
let hold: 'headers' | 'body' | undefined;
let archiveStarted: Promise<void>;
let markArchiveStarted: () => void;
let earlyClose: boolean;

beforeEach(async () => {
    harness.root = await mkdtemp(join(tmpdir(), 'download-recovery-'));
    harness.resolveProxy.mockReset().mockResolvedValue('DIRECT');
    requests = [];
    redirectTarget = undefined;
    responseStatus = 200;
    hold = undefined;
    earlyClose = false;
    archiveStarted = new Promise(resolve => { markArchiveStarted = resolve; });
    server = createServer((request, response) => {
        if (request.url === '/reset') {
            request.socket.destroy();
            return;
        }
        if (request.url === '/hang') {
            return;
        }
        if (request.url === '/proxy-auth') {
            response.writeHead(407, { 'Proxy-Authenticate': 'Negotiate' });
            response.end();
            return;
        }
        if (redirectTarget && request.url === '/route') {
            response.writeHead(302, { Location: redirectTarget });
            response.end();
            return;
        }
        const offset = Number(request.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0);
        markArchiveStarted();
        if (hold === 'headers') return;
        response.writeHead(offset ? 206 : responseStatus, {
            'Content-Length': payload.length - offset,
            ...(offset ? { 'Content-Range': `bytes ${offset}-${payload.length - 1}/${payload.length}` } : {}),
            ETag: '"recovery-v1"',
        });
        if (hold === 'body') response.write(payload.subarray(offset, offset + 8));
        else response.end(payload.subarray(offset));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP server');
    fixtureUrl = `http://127.0.0.1:${address.port}`;
    vi.spyOn(https, 'get').mockImplementation(() => httpRequest(`${fixtureUrl}/reset`).end());
    harness.request.mockReset().mockImplementation((options: Electron.ClientRequestConstructorOptions) => {
        const url = String(options.url);
        const headers = options.headers ?? {};
        requests.push({ url, headers });
        const request = httpRequest(`${fixtureUrl}${url === route ? '/route' : '/archive'}`, {
            method: options.method, headers,
        }, response => {
            if (response.statusCode === 302) {
                request.emit('redirect', 302, options.method, response.headers.location, response.headers);
            } else request.emit('response', response);
        });
        if (earlyClose) request.once('finish', () => request.emit('close'));
        return request;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(harness.root, { recursive: true, force: true });
});

describe('GameBanana download connection recovery', () => {
    it('recovers a reset before the redirect, then hands the assigned mirror to the selector', async () => {
        redirectTarget = mirror;
        const destinationPath = join(harness.root, 'recovered.zip');
        const resolveRedirectCandidates = vi.fn(async () => [mirror]);
        const signal = new AbortController().signal;
        await downloadTransfer({ candidateUrls: [route], destinationPath, signal, onProgress: () => {}, resolveRedirectCandidates });
        expect(await readFile(destinationPath)).toEqual(payload);
        expect(resolveRedirectCandidates).toHaveBeenCalledWith(mirror, signal);
        expect(requests.map(request => request.url)).toEqual([route, mirror]);
        expect(harness.request).toHaveBeenCalledWith(expect.objectContaining({
            redirect: 'manual', credentials: 'omit', cache: 'no-store',
        }));
    });

    it('preserves the validator and range when a suspended transfer needs Chromium', async () => {
        const destinationPath = join(harness.root, 'resumed.zip');
        const offset = 8;
        await writeFile(destinationPath, payload.subarray(0, offset));
        const checkpoint: DownloadTransferCheckpoint = {
            destinationPath, total: payload.length, validator: { header: 'ETag', value: '"recovery-v1"' },
        };
        await downloadTransfer({ candidateUrls: [mirror], destinationPath, checkpoint, onProgress: () => {} });
        expect(await readFile(destinationPath)).toEqual(payload);
        expect(requests[0].headers).toMatchObject({ range: `bytes=${offset}-`, 'if-range': '"recovery-v1"' });
    });

    it('still rejects a Chromium redirect to an untrusted host', async () => {
        redirectTarget = 'https://example.com/archive.zip';
        const destinationPath = join(harness.root, 'untrusted.zip');
        await expect(downloadTransfer({ candidateUrls: [route], destinationPath, onProgress: () => {} }))
            .rejects.toThrow('Download redirect was rejected');
        expect(requests).toHaveLength(1);
        await expect(stat(destinationPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('recovers server-test discovery and exposes HEAD redirects without following them', async () => {
        redirectTarget = mirror;
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', {
            cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
        })));
        const response = await fetchGameBananaDownload(route, { method: 'HEAD', redirect: 'manual' });
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe(mirror);
        expect(requests).toHaveLength(1);
    });

    it('does not bypass an explicit proxy after its connection fails', async () => {
        await saveGameBananaDownloadProxyConfig({ enabled: true, url: 'http://127.0.0.1:1' });
        await expect(fetchGameBananaDownload(route)).rejects.toThrow();
        expect(harness.request).not.toHaveBeenCalled();
    });

    it.each(['ECONNRESET', 'EPROTO', 'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE'])(
        'recovers a server probe after %s', async code => {
            vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', {
                cause: Object.assign(new Error(code), { code }),
            })));
            const response = await fetchGameBananaDownload(mirror);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(payload);
        },
    );

    it('does not retry an HTTP rejection or a certificate verification failure', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
        expect((await fetchGameBananaDownload(route)).status).toBe(403);
        const failure = new TypeError('fetch failed', {
            cause: Object.assign(new Error('certificate expired'), { code: 'CERT_HAS_EXPIRED' }),
        });
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
        await expect(fetchGameBananaDownload(route)).rejects.toBe(failure);
        expect(harness.request).not.toHaveBeenCalled();
    });

    it('honors a server probe that forbids redirects', async () => {
        redirectTarget = mirror;
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', {
            cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        })));
        await expect(fetchGameBananaDownload(route, { redirect: 'error' })).rejects.toThrow('Unexpected redirect');
        expect(requests).toHaveLength(1);
    });

    it('does not bypass a supplied transfer proxy agent', async () => {
        const { Agent } = await import('https');
        const agent = new Agent();
        try {
            await expect(downloadTransfer({
                candidateUrls: [route], destinationPath: join(harness.root, 'proxy.zip'), agent, onProgress: () => {},
            })).rejects.toThrow('socket hang up');
            expect(harness.request).not.toHaveBeenCalled();
        } finally { agent.destroy(); }
    });

    it('cancels Chromium while waiting for response headers', async () => {
        hold = 'headers';
        const cancel = new AbortController();
        const destinationPath = join(harness.root, 'cancelled.zip');
        const transfer = downloadTransfer({ candidateUrls: [route], destinationPath, signal: cancel.signal, onProgress: () => {} });
        const rejected = expect(transfer).rejects.toThrow('CANCELLED_BY_USER');
        await archiveStarted;
        cancel.abort();
        await rejected;
        await expect(stat(destinationPath)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('cancels Chromium while the destination file is opening', async () => {
        const cancel = new AbortController();
        const open = fsPromises.open;
        vi.spyOn(fsPromises, 'open').mockImplementationOnce(async (...args: Parameters<typeof open>) => {
            cancel.abort();
            await new Promise(resolve => setTimeout(resolve, 50));
            return open(...args);
        });
        await expect(downloadTransfer({
            candidateUrls: [mirror], destinationPath: join(harness.root, 'opening.zip'), signal: cancel.signal, onProgress: () => {},
        })).rejects.toThrow('CANCELLED_BY_USER');
    });

    it('suspends a Chromium body and resumes its partial file', async () => {
        hold = 'body';
        const pause = new AbortController();
        const checkpoint: DownloadTransferCheckpoint = {};
        const destinationPath = join(harness.root, 'paused.zip');
        await expect(downloadTransfer({
            candidateUrls: [mirror], destinationPath, checkpoint, pauseSignal: pause.signal,
            onProgress: () => pause.abort(),
        })).rejects.toBeInstanceOf(DownloadSuspendedError);
        expect(await readFile(destinationPath)).toEqual(payload.subarray(0, 8));
        hold = undefined;
        await downloadTransfer({ candidateUrls: [mirror], destinationPath, checkpoint, onProgress: () => {} });
        expect(await readFile(destinationPath)).toEqual(payload);
        expect(requests.at(-1)?.headers).toMatchObject({ range: 'bytes=8-', 'if-range': '"recovery-v1"' });
    });

    it('bounds the Chromium header wait by the connection timeout', async () => {
        hold = 'headers';
        await expect(downloadTransfer({
            candidateUrls: [mirror], destinationPath: join(harness.root, 'timeout.zip'),
            connectionTimeoutMs: 150, onProgress: () => {},
        })).rejects.toThrow('Download connection timed out');
        expect(requests).toHaveLength(1);
    });

    it('keeps reading after Electron closes the writable side before response headers', async () => {
        earlyClose = true;
        const destinationPath = join(harness.root, 'early-close.zip');
        await downloadTransfer({ candidateUrls: [mirror], destinationPath, onProgress: () => {} });
        expect(await readFile(destinationPath)).toEqual(payload);
    });

    it('reports an unsupported Chromium response status without throwing from the event handler', async () => {
        responseStatus = 999;
        await expect(downloadTransfer({
            candidateUrls: [mirror], destinationPath: join(harness.root, 'invalid-status.zip'), onProgress: () => {},
        })).rejects.toThrow('status');
    });

    it('retries with Chromium when Node silently times out waiting for headers', async () => {
        vi.spyOn(https, 'get').mockImplementation(() => httpRequest(`${fixtureUrl}/hang`).end());
        const destinationPath = join(harness.root, 'timeout-recovered.zip');
        await downloadTransfer({
            candidateUrls: [mirror],
            destinationPath,
            connectionTimeoutMs: 240,
            onProgress: () => {},
        });
        expect(await readFile(destinationPath)).toEqual(payload);
        expect(requests.map((request) => request.url)).toEqual([mirror]);
    });

    it('retries a hanging server probe through Chromium within the probe timeout', async () => {
        const hangingFetch = vi.fn((_input: string | URL | Request, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                    reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError'));
                }, { once: true });
            }),
        );
        vi.stubGlobal('fetch', hangingFetch);

        const bounded = createGameBananaDownloadFetch(50);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 300);
        try {
            const response = await bounded(mirror, { signal: controller.signal });
            expect(Buffer.from(await response.arrayBuffer())).toEqual(payload);
            expect(requests.map((request) => request.url)).toEqual([mirror]);
        } finally {
            clearTimeout(timer);
        }
    });

    it('recovers a hanging mirror speed test through Chromium instead of failing all probes', async () => {
        vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            if (url.includes('/Util/Fileservers')) {
                return Promise.resolve(Response.json({
                    _aRecords: [{ _sDomain: 'filecache20', _sState: 'up', _aStats: { _a10min: { _fRate: 500 } } }],
                }));
            }
            if (url.includes('/Tool/22583')) {
                return Promise.resolve(Response.json({
                    _aFiles: [{ _sDownloadUrl: route, _tsDateAdded: 1, _bIsArchived: false }],
                }));
            }
            if (url === route) {
                return Promise.resolve(new Response(null, { status: 302, headers: { Location: mirror } }));
            }
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                    reject(new DOMException('aborted', 'AbortError'));
                }, { once: true });
            });
        }));
        harness.request.mockImplementation((options: Electron.ClientRequestConstructorOptions) => {
            const url = String(options.url);
            const headers = options.headers ?? {};
            requests.push({ url, headers });
            const req = httpRequest(`${fixtureUrl}/archive`, {
                method: options.method,
                headers: { ...headers, range: 'bytes=0-' },
            }, (response) => {
                response.statusCode = 206;
                response.headers['content-range'] = `bytes 0-${payload.length - 1}/${payload.length}`;
                response.headers['content-length'] = String(payload.length);
                req.emit('response', response);
            });
            return req;
        });

        let clock = 0;
        const selector = createGameBananaFileServerSelector({
            probeTimeoutMs: 240,
            now: () => (clock += 10),
        });
        const diagnostics = await selector.testServers();
        expect(diagnostics.preferredServer).toBe('filecache20');
        expect(diagnostics.testedServers).toEqual([
            expect.objectContaining({ server: 'filecache20', available: true }),
        ]);
    });

    it('recovers from Node UND_ERR_CONNECT_TIMEOUT and TimeoutError on server probes', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', {
            cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
        })));
        const first = await fetchGameBananaDownload(mirror);
        expect(Buffer.from(await first.arrayBuffer())).toEqual(payload);

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')));
        const second = await fetchGameBananaDownload(mirror);
        expect(Buffer.from(await second.arrayBuffer())).toEqual(payload);
    });

    it('falls back to Chromium when a system-resolved proxy fails or requests auth', async () => {
        harness.resolveProxy.mockResolvedValue('PROXY 127.0.0.1:1; DIRECT');
        const probe = await fetchGameBananaDownload(mirror);
        expect(Buffer.from(await probe.arrayBuffer())).toEqual(payload);
        expect(requests).toHaveLength(1);

        const systemAgent = await getGameBananaDownloadProxyAgent(mirror);
        expect(systemAgent).toBeDefined();
        vi.spyOn(https, 'get').mockImplementation(((_url: unknown, _options: unknown, callback?: (res: import('http').IncomingMessage) => void) =>
            httpRequest(`${fixtureUrl}/proxy-auth`, callback).end()) as typeof https.get);
        const destinationPath = join(harness.root, 'system-proxy-407.zip');
        await downloadTransfer({
            candidateUrls: [mirror],
            destinationPath,
            agent: systemAgent,
            onProgress: () => {},
        });
        expect(await readFile(destinationPath)).toEqual(payload);
        expect(requests).toHaveLength(2);
    });

    it('recovers through Chromium on stalled CONNECT, premature CONNECT close, and refused SOCKS5 system proxies', async () => {
        // Restore real https.get so HttpsProxyAgent/SocksProxyAgent actually run.
        vi.mocked(https.get).mockRestore();
        const extraServers: net.Server[] = [];
        const extraSockets = new Set<Socket>();
        const startTcp = async (handler: (socket: Socket) => void): Promise<number> => {
            const tcp = net.createServer((socket) => {
                extraSockets.add(socket);
                socket.once('close', () => extraSockets.delete(socket));
                handler(socket);
            });
            extraServers.push(tcp);
            await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
            const addr = tcp.address();
            if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
            return addr.port;
        };

        try {
            // 1. Stalled CONNECT proxy (accepts TCP, never replies)
            const stalledPort = await startTcp((socket) => { socket.resume(); });
            harness.resolveProxy.mockResolvedValue(`PROXY 127.0.0.1:${stalledPort}; DIRECT`);
            const stalledProbe = await createGameBananaDownloadFetch(60)(mirror);
            expect(Buffer.from(await stalledProbe.arrayBuffer())).toEqual(payload);

            const stalledAgent = await getGameBananaDownloadProxyAgent(mirror);
            const stalledPath = join(harness.root, 'stalled-proxy.zip');
            await downloadTransfer({
                candidateUrls: [mirror],
                destinationPath: stalledPath,
                agent: stalledAgent,
                connectionTimeoutMs: 240,
                onProgress: () => {},
            });
            expect(await readFile(stalledPath)).toEqual(payload);

            // Cancelling during a stalled CONNECT settles immediately instead of hanging.
            const cancel = new AbortController();
            setTimeout(() => cancel.abort(), 30);
            await expect(downloadTransfer({
                candidateUrls: [mirror],
                destinationPath: join(harness.root, 'stalled-cancel.zip'),
                agent: stalledAgent,
                signal: cancel.signal,
                connectionTimeoutMs: 5_000,
                onProgress: () => {},
            })).rejects.toThrow('CANCELLED_BY_USER');

            // Pending CONNECT sockets from timed-out and cancelled requests must close on their own.
            await vi.waitFor(() => expect(extraSockets.size).toBe(0));

            // 2. Premature CONNECT close (error without .code/.cause)
            const closingPort = await startTcp((socket) => { socket.once('data', () => socket.end()); });
            harness.resolveProxy.mockResolvedValue(`PROXY 127.0.0.1:${closingPort}; DIRECT`);
            const closingProbe = await fetchGameBananaDownload(mirror);
            expect(Buffer.from(await closingProbe.arrayBuffer())).toEqual(payload);

            const closingAgent = await getGameBananaDownloadProxyAgent(mirror);
            const closingPath = join(harness.root, 'closing-proxy.zip');
            await downloadTransfer({
                candidateUrls: [mirror],
                destinationPath: closingPath,
                agent: closingAgent,
                onProgress: () => {},
            });
            expect(await readFile(closingPath)).toEqual(payload);

            // 3. Refused SOCKS5 proxy (error without .code/.cause)
            const deadServer = net.createServer();
            await new Promise<void>((resolve) => deadServer.listen(0, '127.0.0.1', resolve));
            const deadAddr = deadServer.address();
            if (!deadAddr || typeof deadAddr === 'string') throw new Error('Expected TCP port');
            const deadPort = deadAddr.port;
            await new Promise<void>((resolve) => deadServer.close(() => resolve()));

            harness.resolveProxy.mockResolvedValue(`SOCKS5 127.0.0.1:${deadPort}; DIRECT`);
            const socksProbe = await fetchGameBananaDownload(mirror);
            expect(Buffer.from(await socksProbe.arrayBuffer())).toEqual(payload);

            const socksAgent = await getGameBananaDownloadProxyAgent(mirror);
            const socksPath = join(harness.root, 'socks-refused.zip');
            await downloadTransfer({
                candidateUrls: [mirror],
                destinationPath: socksPath,
                agent: socksAgent,
                onProgress: () => {},
            });
            expect(await readFile(socksPath)).toEqual(payload);
        } finally {
            for (const socket of extraSockets) socket.destroy();
            await Promise.all(extraServers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
        }
    });

    it('bounds slow resolveProxy calls by abort signal and Node fallback timeout', async () => {
        harness.resolveProxy.mockImplementation(() => new Promise<string>(() => undefined));
        const cancel = new AbortController();
        setTimeout(() => cancel.abort(new DOMException('cancelled', 'AbortError')), 30);
        await expect(createGameBananaDownloadFetch(500)(mirror, { signal: cancel.signal }))
            .rejects.toThrow('cancelled');

        // When resolveProxy hangs past the Node fallback timeout, it falls through instead of hanging forever.
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed', {
            cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        })));
        const recovered = await createGameBananaDownloadFetch(50)(mirror);
        expect(Buffer.from(await recovered.arrayBuffer())).toEqual(payload);
    });

    it('falls back to Chromium on a system-proxy 407 with a non-zero Content-Length body', async () => {
        vi.mocked(https.get).mockRestore();
        const extraSockets = new Set<Socket>();
        const proxy407 = net.createServer((socket) => {
            extraSockets.add(socket);
            socket.once('close', () => extraSockets.delete(socket));
            socket.once('data', () => {
                // Send 407 headers declaring a non-zero body without sending the body so
                // replaying buffered headers on fakeSocket triggers HPE_INVALID_EOF_STATE.
                socket.end(
                    'HTTP/1.1 407 Proxy Authentication Required\r\n' +
                    'Proxy-Authenticate: Negotiate\r\n' +
                    'Content-Length: 128\r\n\r\n',
                );
            });
        });
        await new Promise<void>((resolve) => proxy407.listen(0, '127.0.0.1', resolve));
        const addr = proxy407.address();
        if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');

        try {
            harness.resolveProxy.mockResolvedValue(`PROXY 127.0.0.1:${addr.port}; DIRECT`);

            const systemAgent = await getGameBananaDownloadProxyAgent(mirror);
            expect(systemAgent).toBeDefined();

            // Verify the proxy fixture actually produces a 407 whose body.cancel() rejects.
            const raw407 = await fetchThroughDownloadProxy(new Request(mirror), systemAgent!);
            expect(raw407.status).toBe(407);
            await expect(raw407.body?.cancel()).rejects.toThrow();

            const probeResponse = await createGameBananaDownloadFetch(1_000)(mirror);
            expect(Buffer.from(await probeResponse.arrayBuffer())).toEqual(payload);
            expect(requests.map((request) => request.url)).toEqual([mirror]);

            // Also verify fallback when body.cancel() rejects with HPE_INVALID_EOF_STATE
            // (not classified as a system-proxy connection failure).
            const cancelSpy = vi.spyOn(ReadableStream.prototype, 'cancel').mockRejectedValueOnce(
                Object.assign(new Error('Parse Error: Invalid EOF state'), { code: 'HPE_INVALID_EOF_STATE' }),
            );
            try {
                const eofResponse = await createGameBananaDownloadFetch(1_000)(mirror);
                expect(Buffer.from(await eofResponse.arrayBuffer())).toEqual(payload);
                expect(cancelSpy).toHaveBeenCalledTimes(1);
                expect(requests).toHaveLength(2);
            } finally {
                cancelSpy.mockRestore();
            }

            const destinationPath = join(harness.root, 'system-proxy-407-content-length.zip');
            await downloadTransfer({
                candidateUrls: [mirror],
                destinationPath,
                agent: systemAgent,
                onProgress: () => {},
            });
            expect(await readFile(destinationPath)).toEqual(payload);
            expect(requests).toHaveLength(3);
            await vi.waitFor(() => expect(extraSockets.size).toBe(0));
        } finally {
            for (const socket of extraSockets) socket.destroy();
            await new Promise<void>((resolve) => proxy407.close(() => resolve()));
        }
    });
});
