import http, { type Server } from 'http';
import net, { type Socket } from 'net';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createDownloadProxyAgent,
    createSystemDownloadProxyAgent,
    fetchThroughDownloadProxy,
    isSystemDownloadProxyAgent,
    isSystemProxyConnectionFailure,
    parseDownloadProxyUrl,
    parseSystemProxyRule,
} from './downloadProxyTransport';
import { downloadTransfer } from './downloadTransfer';

const body = Buffer.from('shared movement effects '.repeat(1024));
let origin: Server;
let originPort: number;
let proxy: Server | net.Server;
let sockets: Set<Socket>;
let root: string;
let connects: string[];
let auth: string | undefined;
let originHits: number;

async function listen(server: Server | net.Server): Promise<number> {
    server.on('connection', (socket: Socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Server did not bind');
    return address.port;
}

async function connectProxy(): Promise<string> {
    proxy = http.createServer();
    proxy.on('connect', (request, client, head) => {
        connects.push(request.url ?? '');
        auth = request.headers['proxy-authorization'];
        const target = net.connect(originPort, '127.0.0.1', () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) target.write(head);
            client.pipe(target).pipe(client);
        });
        sockets.add(target);
        target.on('error', () => client.destroy());
        client.on('error', () => target.destroy());
        client.on('close', () => target.destroy());
    });
    return `http://user:pass@127.0.0.1:${await listen(proxy)}`;
}

describe('download proxy transport', () => {
    beforeEach(async () => {
        sockets = new Set(); connects = []; auth = undefined; originHits = 0;
        root = mkdtempSync(join(tmpdir(), 'proxy-transfer-'));
        origin = http.createServer((request, response) => {
            originHits++;
            expect(request.headers['proxy-authorization']).toBeUndefined();
            if (request.url === '/redirect') { response.writeHead(302, { Location: '/file' }).end(); return; }
            if (request.url === '/hang') { response.writeHead(200); response.write('partial'); return; }
            const start = Number(request.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
            if (request.url === '/partial') {
                if (start > 0) {
                    response.writeHead(503).end();
                    return;
                }
                response.writeHead(200, { 'Content-Length': body.length, ETag: '"same-file"' });
                response.write(body.subarray(0, 64));
                setTimeout(() => response.destroy(), 10);
                return;
            }
            response.writeHead(start ? 206 : 200, {
                'Content-Length': body.length - start,
                ETag: '"same-file"',
                ...(start ? { 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}` } : {}),
            });
            response.end(body.subarray(start));
        });
        originPort = await listen(origin);
    });
    afterEach(async () => {
        for (const socket of sockets) socket.destroy();
        await Promise.all([origin, proxy].filter(Boolean).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
        rmSync(root, { recursive: true, force: true });
    });

    it('uses HTTP CONNECT with proxy auth and safely resumes across mirrors', async () => {
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(await connectProxy()));
        const destination = join(root, 'mod.zip');
        await downloadTransfer({
            agent,
            candidateUrls: [`http://127.0.0.1:${originPort}/partial`, `http://127.0.0.1:${originPort}/file`],
            destinationPath: destination,
            onProgress: () => undefined,
        });
        expect(readFileSync(destination)).toEqual(body);
        expect(connects).toHaveLength(3);
        expect(auth).toBe(`Basic ${Buffer.from('user:pass').toString('base64')}`);
        agent.destroy();
    });

    it('routes bounded fetches through the same proxy and preserves manual redirects', async () => {
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(await connectProxy()));
        const response = await fetchThroughDownloadProxy(new Request(`http://127.0.0.1:${originPort}/file`), agent);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(body);
        const redirect = await fetchThroughDownloadProxy(new Request(`http://127.0.0.1:${originPort}/redirect`, { redirect: 'manual' }), agent);
        expect(redirect.status).toBe(302);
        expect(redirect.headers.get('location')).toBe('/file');
        await redirect.body?.cancel();
        expect(connects).toHaveLength(2);
        agent.destroy();
    });

    it('cancels a response body that has started arriving through a proxy', async () => {
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(await connectProxy()));
        const controller = new AbortController();
        const response = await fetchThroughDownloadProxy(new Request(`http://127.0.0.1:${originPort}/hang`, { signal: controller.signal }), agent);
        const result = response.text();
        controller.abort();
        await expect(result).rejects.toThrow();
        agent.destroy();
    });

    it('sends destination hostnames to a SOCKS5 proxy without local DNS lookup', async () => {
        proxy = net.createServer(client => {
            let buffer = Buffer.alloc(0);
            let greeted = false;
            const receive = (chunk: Buffer) => {
                buffer = Buffer.concat([buffer, chunk]);
                if (!greeted) {
                    if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
                    buffer = buffer.subarray(2 + buffer[1]);
                    greeted = true;
                    client.write(Buffer.from([5, 0]));
                }
                if (buffer.length < 5) return;
                expect(buffer[3]).toBe(3);
                const length = buffer[4];
                if (buffer.length < 7 + length) return;
                connects.push(buffer.subarray(5, 5 + length).toString());
                client.removeListener('data', receive);
                const target = net.connect(originPort, '127.0.0.1', () => {
                    client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
                    client.pipe(target).pipe(client);
                });
                sockets.add(target);
                target.on('error', () => client.destroy());
                client.on('close', () => target.destroy());
            };
            client.on('data', receive);
        });
        const port = await listen(proxy);
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(`socks5://127.0.0.1:${port}`));
        const response = await fetchThroughDownloadProxy(new Request(`http://download.invalid:${originPort}/file`), agent);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(body);
        expect(connects).toEqual(['download.invalid']);
        agent.destroy();
    });

    it('rejects malformed endpoints without including credentials in the error', () => {
        for (const url of ['localhost:1080', 'ftp://user:secret@localhost', 'http://localhost/path', 'http://localhost/?token=secret', 'http://localhost:0', 'http://user:%broken@localhost']) {
            expect(() => parseDownloadProxyUrl(url)).toThrow(/proxy URL/);
            try { parseDownloadProxyUrl(url); } catch (error) { expect(String(error)).not.toContain('secret'); }
        }
    });

    it('fails on a proxy refusal instead of sending the file request directly', async () => {
        proxy = http.createServer();
        proxy.on('connect', (_request, client) => client.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'));
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(`http://127.0.0.1:${await listen(proxy)}`));
        await expect(downloadTransfer({
            agent,
            candidateUrls: [`http://127.0.0.1:${originPort}/file`],
            destinationPath: join(root, 'refused.zip'),
            onProgress: () => undefined,
        })).rejects.toThrow();
        expect(originHits).toBe(0);
        agent.destroy();
    });

    it('parses Chromium PAC proxy rules and marks system proxy agents separately', () => {
        expect(parseSystemProxyRule('DIRECT')).toBeUndefined();
        expect(parseSystemProxyRule('DIRECT; PROXY 127.0.0.1:7890')).toBeUndefined();
        expect(parseSystemProxyRule('PROXY 127.0.0.1:7890; DIRECT')?.toString()).toBe('http://127.0.0.1:7890/');
        expect(parseSystemProxyRule('HTTP [::1]:7890')?.toString()).toBe('http://[::1]:7890/');
        expect(parseSystemProxyRule('HTTPS proxy.example:443')?.toString()).toBe('https://proxy.example/');
        expect(parseSystemProxyRule('SOCKS 127.0.0.1:1080')?.toString()).toBe('socks4a://127.0.0.1:1080');
        expect(parseSystemProxyRule('SOCKS5 127.0.0.1:1080; DIRECT')?.toString()).toBe('socks5h://127.0.0.1:1080');
        expect(parseSystemProxyRule('QUIC proxy.example:443; PROXY 127.0.0.1:7890')?.toString()).toBe('http://127.0.0.1:7890/');
        expect(parseSystemProxyRule('PROXY user:pass@127.0.0.1:7890; PROXY 127.0.0.1:7891')?.toString()).toBe('http://127.0.0.1:7891/');
        expect(parseSystemProxyRule('QUIC proxy.example:443')).toBeUndefined();

        const explicit = createDownloadProxyAgent(parseDownloadProxyUrl('http://127.0.0.1:7890'));
        const system = createSystemDownloadProxyAgent(parseDownloadProxyUrl('http://127.0.0.1:7890'));
        expect(isSystemDownloadProxyAgent(explicit)).toBe(false);
        expect(isSystemDownloadProxyAgent(system)).toBe(true);
        explicit.destroy();
        system.destroy();

        expect(isSystemProxyConnectionFailure(new Error('connect ECONNREFUSED 127.0.0.1:1080'))).toBe(true);
        expect(isSystemProxyConnectionFailure(new Error('Proxy connection ended before receiving CONNECT response'))).toBe(true);
        expect(isSystemProxyConnectionFailure(new Error('Socks5 proxy rejected connection'))).toBe(true);
        expect(isSystemProxyConnectionFailure(Object.assign(new Error('expired'), { code: 'CERT_HAS_EXPIRED' }))).toBe(false);
        expect(isSystemProxyConnectionFailure(Object.assign(new Error('self signed'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }))).toBe(false);
        expect(isSystemProxyConnectionFailure(new TypeError('bad argument'))).toBe(false);
    });

    it('closes pending CONNECT sockets on abort and agent.destroy()', async () => {
        const openSockets = new Set<Socket>();
        const stalledProxy = net.createServer((socket) => {
            openSockets.add(socket);
            socket.once('close', () => openSockets.delete(socket));
            socket.resume();
        });
        const port = await listen(stalledProxy);
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(`http://127.0.0.1:${port}`));
        try {
            const abort = new AbortController();
            const pending = fetchThroughDownloadProxy(
                new Request(`http://127.0.0.1:${originPort}/file`, { signal: abort.signal }),
                agent,
            );
            await new Promise((resolve) => setTimeout(resolve, 40));
            expect(openSockets.size).toBe(1);
            abort.abort();
            await expect(pending).rejects.toThrow();
            await new Promise<void>((resolve, reject) => {
                const deadline = Date.now() + 1_000;
                const check = () => {
                    if (openSockets.size === 0) resolve();
                    else if (Date.now() > deadline) reject(new Error('Pending CONNECT socket leaked'));
                    else setTimeout(check, 10);
                };
                check();
            });

            const pendingDestroy = fetchThroughDownloadProxy(
                new Request(`http://127.0.0.1:${originPort}/file`),
                agent,
            );
            await new Promise((resolve) => setTimeout(resolve, 40));
            expect(openSockets.size).toBe(1);
            agent.destroy();
            await expect(pendingDestroy).rejects.toThrow();
            await new Promise<void>((resolve, reject) => {
                const deadline = Date.now() + 1_000;
                const check = () => {
                    if (openSockets.size === 0) resolve();
                    else if (Date.now() > deadline) reject(new Error('CONNECT socket leaked after agent.destroy()'));
                    else setTimeout(check, 10);
                };
                check();
            });
        } finally {
            agent.destroy();
            for (const socket of openSockets) socket.destroy();
            await new Promise<void>((resolve) => stalledProxy.close(() => resolve()));
        }
    });

    it('destroys the proxy socket on premature CONNECT EOF and early connect errors', async () => {
        const openSockets = new Set<Socket>();
        const mode: { current: 'eof' | 'reset' | 'stall' } = { current: 'eof' };
        const flakyProxy = net.createServer({ allowHalfOpen: true }, (socket) => {
            openSockets.add(socket);
            socket.once('close', () => openSockets.delete(socket));
            socket.once('data', () => {
                if (mode.current === 'eof') socket.end();
                else if (mode.current === 'reset') socket.resetAndDestroy();
                else socket.resume();
            });
        });
        const port = await listen(flakyProxy);
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(`http://127.0.0.1:${port}`));
        const createdSockets: Socket[] = [];
        const realNetConnect = net.connect.bind(net);
        const connectSpy = vi.spyOn(net, 'connect').mockImplementation(((...args: Parameters<typeof net.connect>) => {
            const clientSocket = realNetConnect(...args);
            createdSockets.push(clientSocket);
            return clientSocket;
        }) as typeof net.connect);

        const waitForSocketsClosed = () => new Promise<void>((resolve, reject) => {
            const deadline = Date.now() + 1_000;
            const check = () => {
                if (openSockets.size === 0) resolve();
                else if (Date.now() > deadline) reject(new Error('Half-open proxy socket leaked'));
                else setTimeout(check, 10);
            };
            check();
        });

        try {
            // 1. Premature EOF (server sends FIN only on a half-open socket).
            mode.current = 'eof';
            await expect(fetchThroughDownloadProxy(
                new Request(`http://127.0.0.1:${originPort}/file`),
                agent,
            )).rejects.toThrow('Proxy connection ended before receiving CONNECT response');
            expect(createdSockets.at(-1)?.destroyed).toBe(true);
            await waitForSocketsClosed();

            // 2. Early socket error (connection reset during CONNECT).
            mode.current = 'reset';
            await expect(fetchThroughDownloadProxy(
                new Request(`http://127.0.0.1:${originPort}/file`),
                agent,
            )).rejects.toThrow();
            expect(createdSockets.at(-1)?.destroyed).toBe(true);
            await waitForSocketsClosed();

            // 3. Synchronous error inside connect() before socket handoff.
            mode.current = 'stall';
            const throwingAgent = createDownloadProxyAgent(parseDownloadProxyUrl(`http://127.0.0.1:${port}`));
            (throwingAgent as unknown as { proxyHeaders: () => Record<string, string> }).proxyHeaders = () => {
                throw new Error('proxyHeaders failed');
            };
            try {
                await expect(fetchThroughDownloadProxy(
                    new Request(`http://127.0.0.1:${originPort}/file`),
                    throwingAgent,
                )).rejects.toThrow('proxyHeaders failed');
                expect(createdSockets.at(-1)?.destroyed).toBe(true);
                await waitForSocketsClosed();
            } finally {
                throwingAgent.destroy();
            }
        } finally {
            connectSpy.mockRestore();
            agent.destroy();
            for (const socket of openSockets) socket.destroy();
            await new Promise<void>((resolve) => flakyProxy.close(() => resolve()));
        }
    });

    it('rejects malformed CONNECT status lines and destroys the proxy socket', async () => {
        const malformedResponses = [
            'HTTP/1.1  200 OK\r\n\r\n',
            'HTTP/1.1 000 OK\r\n\r\n',
            'HTTP/1.1 099 OK\r\n\r\n',
            'HTTP/1.1 600 OK\r\n\r\n',
            'HTTP/1.1 abc OK\r\n\r\n',
        ];
        let nextResponse = malformedResponses[0];
        const openSockets = new Set<Socket>();
        const malformedProxy = net.createServer((socket) => {
            openSockets.add(socket);
            socket.once('close', () => openSockets.delete(socket));
            socket.once('data', () => {
                socket.write(nextResponse);
            });
        });
        const port = await listen(malformedProxy);
        const agent = createDownloadProxyAgent(parseDownloadProxyUrl(`http://127.0.0.1:${port}`));
        const createdSockets: Socket[] = [];
        const realNetConnect = net.connect.bind(net);
        const connectSpy = vi.spyOn(net, 'connect').mockImplementation(((...args: Parameters<typeof net.connect>) => {
            const clientSocket = realNetConnect(...args);
            createdSockets.push(clientSocket);
            return clientSocket;
        }) as typeof net.connect);
        try {
            for (const responseText of malformedResponses) {
                nextResponse = responseText;
                await expect(fetchThroughDownloadProxy(
                    new Request(`http://127.0.0.1:${originPort}/file`),
                    agent,
                )).rejects.toThrow('No header received from proxy CONNECT response');
                expect(createdSockets.at(-1)?.destroyed).toBe(true);
                await new Promise<void>((resolve, reject) => {
                    const deadline = Date.now() + 1_000;
                    const check = () => {
                        if (openSockets.size === 0) resolve();
                        else if (Date.now() > deadline) reject(new Error(`Socket leaked for response: ${JSON.stringify(responseText)}`));
                        else setTimeout(check, 10);
                    };
                    check();
                });
            }
            expect(originHits).toBe(0);
        } finally {
            connectSpy.mockRestore();
            agent.destroy();
            for (const socket of openSockets) socket.destroy();
            await new Promise<void>((resolve) => malformedProxy.close(() => resolve()));
        }
    });
});
