import http, { type Agent, type IncomingMessage } from 'http';
import https from 'https';
import net from 'net';
import { Readable } from 'stream';
import tls from 'tls';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { isAllowedGameBananaDownloadHostname } from './security';
import { isGameBananaConnectionFailure } from './gamebananaDownloadTransport';

export function parseDownloadProxyUrl(value: string): URL {
    let url: URL;
    try {
        if (!value.includes('://')) throw new Error();
        url = new URL(value.trim());
        decodeURIComponent(url.username);
        decodeURIComponent(url.password);
    } catch {
        throw new Error('Enter a valid HTTP, HTTPS, or SOCKS proxy URL.');
    }
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(url.protocol) ||
        !url.hostname || url.port === '0' || (url.pathname !== '' && url.pathname !== '/') || url.search || url.hash) {
        throw new Error('Use an HTTP, HTTPS, or SOCKS proxy URL without a path or query.');
    }
    // Send destination hostnames to SOCKS5 proxies, as HTTP CONNECT already does.
    if (url.protocol === 'socks5:') url.protocol = 'socks5h:';
    return url;
}

const systemProxyAgents = new WeakSet<Agent>();

export function parseSystemProxyRule(rule: string): URL | undefined {
    for (const rawEntry of rule.split(';')) {
        const entry = rawEntry.trim();
        if (!entry) continue;
        const parts = entry.split(/\s+/);
        const scheme = parts[0].toUpperCase();
        if (scheme === 'DIRECT') return undefined;
        if (parts.length !== 2) continue;
        const protocol =
            scheme === 'PROXY' || scheme === 'HTTP' ? 'http' :
            scheme === 'HTTPS' ? 'https' :
            scheme === 'SOCKS' || scheme === 'SOCKS4' ? 'socks4a' :
            scheme === 'SOCKS5' ? 'socks5h' :
            undefined;
        if (!protocol) continue;
        try {
            const parsed = parseDownloadProxyUrl(`${protocol}://${parts[1]}`);
            if (parsed.username || parsed.password) continue;
            return parsed;
        } catch {
            continue;
        }
    }
    return undefined;
}

const MAX_CONNECT_RESPONSE_BYTES = 64 * 1024;

function readConnectResponse(
    socket: net.Socket,
): Promise<{ statusCode: number; buffered: Buffer; bodyOffset: number }> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        const cleanup = () => {
            socket.removeListener('end', onEnd);
            socket.removeListener('error', onError);
            socket.removeListener('close', onClose);
            socket.removeListener('readable', onReadable);
        };
        const onEnd = () => {
            cleanup();
            socket.destroy();
            reject(new Error('Proxy connection ended before receiving CONNECT response'));
        };
        const onClose = () => {
            cleanup();
            socket.destroy();
            reject(new Error('Proxy connection closed before receiving CONNECT response'));
        };
        const onError = (error: Error) => {
            cleanup();
            socket.destroy();
            reject(error);
        };
        const onReadable = () => {
            const chunk = socket.read() as Buffer | null;
            if (!chunk) {
                socket.once('readable', onReadable);
                return;
            }
            chunks.push(chunk);
            total += chunk.length;
            if (total > MAX_CONNECT_RESPONSE_BYTES) {
                cleanup();
                socket.destroy();
                reject(new Error('Proxy CONNECT response headers exceeded 64 KiB'));
                return;
            }
            const buffered = Buffer.concat(chunks, total);
            const endOfHeaders = buffered.indexOf('\r\n\r\n');
            if (endOfHeaders === -1) {
                socket.once('readable', onReadable);
                return;
            }
            const firstLine = buffered.subarray(0, endOfHeaders).toString('ascii').split('\r\n')[0] ?? '';
            const rawStatusCode = firstLine.split(' ')[1] ?? '';
            const statusCode = /^\d{3}$/.test(rawStatusCode) ? Number(rawStatusCode) : NaN;
            if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
                cleanup();
                socket.destroy();
                reject(new Error('No header received from proxy CONNECT response'));
                return;
            }
            cleanup();
            resolve({ statusCode, buffered, bodyOffset: endOfHeaders + 4 });
        };
        socket.on('error', onError);
        socket.on('end', onEnd);
        socket.on('close', onClose);
        onReadable();
    });
}

/**
 * HttpsProxyAgent does not close its CONNECT socket when the request is
 * destroyed, aborted, timed out, or the agent is destroyed while waiting for
 * CONNECT headers. Track pending sockets so cancellation never leaks FDs.
 */
class AbortableHttpsProxyAgent extends HttpsProxyAgent<string> {
    private readonly pendingSockets = new Set<net.Socket>();

    override destroy(): void {
        for (const socket of this.pendingSockets) socket.destroy();
        this.pendingSockets.clear();
        super.destroy();
    }

    override async connect(
        req: http.ClientRequest,
        opts: Parameters<HttpsProxyAgent<string>['connect']>[1],
    ): Promise<net.Socket> {
        if (req.destroyed) throw new Error('Proxy connection aborted');
        if (!opts.host) throw new TypeError('No "host" provided');

        const connectOpts = this.connectOpts;
        const socket: net.Socket = this.proxy.protocol === 'https:'
            ? tls.connect(
                connectOpts.servername === undefined && connectOpts.host && !net.isIP(connectOpts.host)
                    ? { ...connectOpts, servername: connectOpts.host }
                    : connectOpts,
            )
            : net.connect(connectOpts);

        this.pendingSockets.add(socket);
        const onTimeout = () => {
            socket.destroy(Object.assign(new Error('Proxy connection timed out'), { code: 'ETIMEDOUT' }));
        };
        socket.once('timeout', onTimeout);

        const originalDestroy = req.destroy.bind(req);
        req.destroy = ((error?: Error) => {
            socket.destroy();
            return originalDestroy(error);
        }) as typeof req.destroy;

        let handedOff = false;
        try {
            const rawHeaders = typeof this.proxyHeaders === 'function'
                ? this.proxyHeaders()
                : { ...this.proxyHeaders };
            const host = net.isIPv6(opts.host) ? `[${opts.host}]` : opts.host;
            if (this.proxy.username || this.proxy.password) {
                const auth = `${decodeURIComponent(this.proxy.username)}:${decodeURIComponent(this.proxy.password)}`;
                rawHeaders['Proxy-Authorization'] = `Basic ${Buffer.from(auth).toString('base64')}`;
            }
            rawHeaders.Host = `${host}:${opts.port}`;
            if (!rawHeaders['Proxy-Connection']) rawHeaders['Proxy-Connection'] = 'close';
            let payload = `CONNECT ${host}:${opts.port} HTTP/1.1\r\n`;
            for (const [key, value] of Object.entries(rawHeaders)) {
                if (value !== undefined) {
                    payload += `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}\r\n`;
                }
            }
            const responsePromise = readConnectResponse(socket);
            socket.write(`${payload}\r\n`);
            const { statusCode, buffered, bodyOffset } = await responsePromise;
            if (req.destroyed) {
                socket.destroy();
                throw new Error('Proxy connection aborted');
            }
            if (statusCode === 200) {
                if (buffered.length > bodyOffset) socket.unshift(buffered.subarray(bodyOffset));
                req.once('socket', (assigned) => { setImmediate(() => assigned.resume()); });
                if (opts.secureEndpoint) {
                    const tlsOpts: tls.ConnectionOptions = {
                        ...(opts as tls.ConnectionOptions),
                        socket,
                    };
                    delete tlsOpts.host;
                    delete tlsOpts.path;
                    delete tlsOpts.port;
                    if (tlsOpts.servername === undefined && opts.host && !net.isIP(opts.host)) {
                        tlsOpts.servername = opts.host;
                    }
                    const tlsSocket = tls.connect(tlsOpts);
                    handedOff = true;
                    return tlsSocket;
                }
                handedOff = true;
                return socket;
            }
            socket.destroy();
            const fakeSocket = new net.Socket({ writable: false });
            fakeSocket.readable = true;
            req.once('socket', (assigned) => {
                assigned.push(buffered);
                assigned.push(null);
            });
            return fakeSocket;
        } finally {
            socket.removeListener('timeout', onTimeout);
            this.pendingSockets.delete(socket);
            req.destroy = originalDestroy;
            if (!handedOff) socket.destroy();
        }
    }
}

export function createDownloadProxyAgent(url: URL): Agent {
    return url.protocol.startsWith('socks')
        ? new SocksProxyAgent(url, { timeout: 30_000 })
        : new AbortableHttpsProxyAgent(url, { timeout: 30_000 });
}

export function createSystemDownloadProxyAgent(url: URL): Agent {
    const agent = createDownloadProxyAgent(url);
    systemProxyAgents.add(agent);
    return agent;
}

export function isSystemDownloadProxyAgent(agent: Agent | undefined): boolean {
    return agent !== undefined && systemProxyAgents.has(agent);
}

function isCertificateVerificationError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    if ('code' in error && typeof error.code === 'string' &&
        /^(CERT_.*|ERR_TLS_CERT_.*|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT.*|HOSTNAME_MISMATCH)$/.test(error.code)) {
        return true;
    }
    return error.cause !== undefined && error.cause !== error && isCertificateVerificationError(error.cause);
}

/**
 * socks-proxy-agent and https-proxy-agent often reject with plain Errors that
 * omit `.code`/`.cause` (e.g. SOCKS ECONNREFUSED or premature CONNECT EOF).
 * Recognize those for OS-resolved proxies while keeping TLS cert errors fatal.
 */
export function isSystemProxyConnectionFailure(error: unknown): boolean {
    if (isCertificateVerificationError(error)) return false;
    if (isGameBananaConnectionFailure(error)) return true;
    if (!(error instanceof Error)) return false;
    if (/\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|EPROTO)\b|Proxy connection|CONNECT response|Socks[45]?\b|Socket closed/i.test(error.message)) {
        return true;
    }
    return error.cause !== undefined && error.cause !== error && isSystemProxyConnectionFailure(error.cause);
}

export function isGameBananaProxyTarget(url: URL): boolean {
    return url.protocol === 'https:' && isAllowedGameBananaDownloadHostname(url.hostname);
}

function proxyResponse(request: Request, agent: Agent): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
        if (request.signal.aborted) {
            reject(request.signal.reason ?? new DOMException('The operation was aborted', 'AbortError'));
            return;
        }
        const headers = Object.fromEntries(request.headers);
        const url = new URL(request.url);
        const transport = url.protocol === 'https:' ? https : http;
        let settled = false;
        const cleanup = () => request.signal.removeEventListener('abort', onAbort);
        const finish = (error?: unknown, response?: IncomingMessage) => {
            if (settled) {
                response?.destroy();
                return;
            }
            settled = true;
            cleanup();
            if (error !== undefined) reject(error);
            else resolve(response!);
        };
        const onAbort = () => {
            const reason = request.signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
            // HttpsProxyAgent awaits a CONNECT response without listening to
            // req.destroy(), so settle on abort instead of hanging forever.
            outgoing.destroy(reason instanceof Error ? reason : undefined);
            finish(reason);
        };
        const outgoing = transport.request(url, {
            method: request.method,
            headers,
            agent,
            signal: request.signal,
        }, (response) => finish(undefined, response));
        outgoing.on('error', (error) => finish(error));
        request.signal.addEventListener('abort', onAbort, { once: true });
        outgoing.end();
    });
}

/** The mirror selector only needs GET/HEAD, with explicit redirect handling. */
export async function fetchThroughDownloadProxy(request: Request, agent: Agent): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
        throw new Error('The download proxy supports GET and HEAD requests.');
    }
    for (let redirects = 0; ; redirects++) {
        const incoming = await proxyResponse(request, agent);
        const status = incoming.statusCode ?? 502;
        if ([301, 302, 303, 307, 308].includes(status) && request.redirect !== 'manual') {
            incoming.destroy();
            if (request.redirect === 'error' || redirects >= 5 || !incoming.headers.location) {
                throw new Error('Unexpected redirect during download server testing.');
            }
            const target = new URL(incoming.headers.location, request.url);
            if (!isGameBananaProxyTarget(target)) throw new Error('Download proxy redirect was rejected.');
            request = new Request(target, request);
            continue;
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
            if (value !== undefined) {
                for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
            }
        }
        const noBody = request.method === 'HEAD' || [204, 205, 304].includes(status);
        if (noBody) incoming.resume();
        return new Response(noBody ? null : Readable.toWeb(incoming), { status, headers });
    }
}
