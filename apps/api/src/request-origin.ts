import type { FastifyRequest } from 'fastify';
import { isIP } from 'node:net';
import { DomainError } from '@squirrel/domain';

const DEFAULT_ALLOWED_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

function entries(value?: string | readonly string[]): string[] {
  if (!value) return [];
  return (typeof value === 'string' ? value.split(',') : value)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizedHostname(value: string): string {
  return value.toLowerCase().replace(/^\[|\]$/g, '');
}

function parseAuthority(value: string): URL | undefined {
  if (!value || /[\s,@/?#\\]/.test(value)) return undefined;
  try {
    const parsed = new URL(`http://${value}`);
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/** Recognize loopback Host values; pair this with the socket peer check below. */
export function hasLoopbackRequestHost(request: FastifyRequest): boolean {
  const authority = typeof request.headers.host === 'string' ? parseAuthority(request.headers.host) : undefined;
  return authority !== undefined && LOOPBACK_HOSTNAMES.has(normalizedHostname(authority.hostname));
}

/** Host alone is spoofable; this is true only for an actual loopback socket peer too. */
export function isLoopbackRequestHost(request: FastifyRequest): boolean {
  return hasLoopbackRequestHost(request) && isLoopbackAddress(request.raw.socket.remoteAddress);
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  if (address === '::1') return true;
  if (address.startsWith('::ffff:')) {
    const mappedAddress = address.slice('::ffff:'.length);
    if (isIP(mappedAddress) !== 4) return false;
    return Number(mappedAddress.split('.')[0]) === 127;
  }
  return isIP(address) === 4 && Number(address.split('.')[0]) === 127;
}

function canonicalIp(address: string): string | undefined {
  if (address.includes('%')) return undefined;
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return undefined;
  const normalized = new URL('http://[' + address + ']').hostname.slice(1,-1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(normalized);
  if (!mapped) return normalized;
  const high = parseInt(mapped[1]!,16), low = parseInt(mapped[2]!,16);
  return [high >> 8,high & 255,low >> 8,low & 255].join('.');
}

export function parseProxyPeers(value?: string | readonly string[]): Set<string> {
  if (value === undefined || value === '') return new Set();
  const list = typeof value === 'string' ? value.split(',') : value;
  return new Set(list.map(item=>{
    const ip = canonicalIp(item.trim());
    if (!ip || ip === '0.0.0.0' || ip === '::') throw new Error('SQUIRREL_TRUSTED_PROXY_IPS requires exact proxy IP addresses.');
    return ip;
  }));
}

/** Single TLS terminator only. Fastify host and protocol handling stays independent of forwarding headers. */
export function resolveClientAddress(request: FastifyRequest, peers: ReadonlySet<string>, origins: readonly string[]): string {
  const peer = request.raw.socket.remoteAddress;
  const ip = peer && canonicalIp(peer);
  if (!ip) throw new DomainError('CLIENT_ADDRESS_REQUIRED','Client address unavailable.',403);
  if (!peers.size) return ip;
  const forwarded = request.headers['x-forwarded-for'];
  if (request.method === 'GET' && request.routeOptions.url === '/api/v1/health'
      && forwarded === undefined && isLoopbackRequestHost(request)) return ip;
  if (!peers.has(ip)) throw new DomainError('PROXY_REQUIRED','Use the configured proxy.',403);
  const client = typeof forwarded === 'string' && canonicalIp(forwarded);
  if (!client) throw new DomainError('PROXY_CLIENT_INVALID','Expected one client IP from the proxy.',400);
  // Host syntax and the hostname allowlist were already checked by assertRequestOrigin.
  const publicOrigin = new URL('https://' + request.headers.host).origin;
  if (!origins.includes(publicOrigin) || (request.headers.origin !== undefined && request.headers.origin !== publicOrigin)) {
    throw new DomainError('ORIGIN_NOT_ALLOWED','The public HTTPS origin does not match.',403);
  }
  if (request.routeOptions.url === '/api/v1/auth/bootstrap') {
    throw new DomainError('BOOTSTRAP_LOCAL_ONLY','Complete first-admin setup before enabling proxy mode.',403);
  }
  return client;
}

/** Parse a comma-separated list of hostnames. The default is loopback-only. */
export function parseAllowedHostnames(value?: string | readonly string[]): string[] {
  const configured = entries(value);
  const hostnames = configured.length ? configured : DEFAULT_ALLOWED_HOSTS;
  const parsed = hostnames.map((entry) => {
    const authority = parseAuthority(entry);
    if (!authority || authority.port) {
      throw new Error('SQUIRREL_ALLOWED_HOSTS must contain hostnames only, without schemes or ports.');
    }
    return normalizedHostname(authority.hostname);
  });
  return [...new Set(parsed)];
}

/** Parse exact browser origins (scheme + host + optional port), without paths. */
export function parseAllowedOrigins(value?: string | readonly string[]): string[] {
  return [...new Set(entries(value).map((entry) => {
    let origin: URL;
    try { origin = new URL(entry); }
    catch { throw new Error('SQUIRREL_ALLOWED_ORIGINS must contain valid http or https origins.'); }
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
      || origin.pathname !== '/' || origin.search || origin.hash || origin.origin === 'null') {
      throw new Error('SQUIRREL_ALLOWED_ORIGINS must contain valid http or https origins without paths.');
    }
    return origin.origin;
  }))];
}

/**
 * Validate every request's Host to reduce DNS-rebinding exposure. If a browser
 * sends Origin, require it to match Host or an exact operator-configured origin.
 */
export function assertRequestOrigin(
  request: FastifyRequest,
  allowedHostnames: readonly string[],
  allowedOrigins: readonly string[],
): void {
  const authority = typeof request.headers.host === 'string' ? parseAuthority(request.headers.host) : undefined;
  if (!authority || !allowedHostnames.includes(normalizedHostname(authority.hostname))) {
    throw new DomainError('HOST_NOT_ALLOWED', 'This host is not allowed to access Squirrel.', 403);
  }

  const rawOrigin = request.headers.origin;
  if (rawOrigin === undefined) return;
  if (typeof rawOrigin !== 'string') {
    throw new DomainError('ORIGIN_NOT_ALLOWED', 'This browser origin is not allowed to access Squirrel.', 403);
  }

  let origin: URL;
  try { origin = new URL(rawOrigin); }
  catch { throw new DomainError('ORIGIN_NOT_ALLOWED', 'This browser origin is not allowed to access Squirrel.', 403); }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash || origin.origin === 'null') {
    throw new DomainError('ORIGIN_NOT_ALLOWED', 'This browser origin is not allowed to access Squirrel.', 403);
  }
  const requestOrigin = new URL(`${request.protocol}://${authority.host}`).origin;
  if (origin.origin !== requestOrigin && !allowedOrigins.includes(origin.origin)) {
    throw new DomainError('ORIGIN_NOT_ALLOWED', 'This browser origin is not allowed to access Squirrel.', 403);
  }
}
