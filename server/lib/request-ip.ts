/**
 * Real client IP for Fastify requests (Cloudflare and Caddy hop-aware).
 */
import { isIP } from "node:net";
import type { FastifyRequest } from "fastify";

const CLOUDFLARE_V4 = [
  "173.245.48.0/20",
  "103.21.244.0/22",
  "103.22.200.0/22",
  "103.31.4.0/22",
  "141.101.64.0/18",
  "108.162.192.0/18",
  "190.93.240.0/20",
  "188.114.96.0/20",
  "197.234.240.0/22",
  "198.41.128.0/17",
  "162.158.0.0/15",
  "104.16.0.0/13",
  "104.24.0.0/14",
  "172.64.0.0/13",
  "131.0.72.0/22",
];

const CLOUDFLARE_V6 = [
  "2400:cb00::/32",
  "2606:4700::/32",
  "2803:f800::/32",
  "2405:b500::/32",
  "2405:8100::/32",
  "2a06:98c0::/29",
  "2c0f:f248::/32",
];

function stripZone(ip: string): string {
  const pct = ip.indexOf("%");
  const host = pct === -1 ? ip : ip.slice(0, pct);
  if (host.startsWith("::ffff:") && host.includes(".")) return host.slice(host.lastIndexOf(":") + 1);
  return host;
}

function ipv4ToBig(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function ipv6ToBig(ip: string): bigint | null {
  const host = stripZone(ip);
  if (host.startsWith("::ffff:") && host.includes(".")) {
    const v4 = ipv4ToBig(host.slice(host.lastIndexOf(":") + 1));
    return v4 === null ? null : v4;
  }
  const halves = host.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (head.length + tail.length);
  if (missing < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    value = (value << 16n) | BigInt(parseInt(group, 16));
  }
  return value;
}

/**
 * The network an address stands for, as user_ips keys it. IPv4 is itself. An
 * IPv6 address is its /64: a home or a phone is handed a whole /64 and rotates
 * the low half every few hours, so the full address matches nothing a day
 * later. Written out in full ("2001:0db8:0000:0000::/64") so every spelling of
 * one prefix is one key. Anything that is not an address comes back as it is.
 */
export function ipNetKey(ip: string): string {
  const host = stripZone(ip.trim());
  if (isIP(host) !== 6) return host;
  const value = ipv6ToBig(host);
  if (value === null) return host;
  // ::ffff:0102:0304 is 1.2.3.4 too; stripZone only unwraps the dotted form.
  if (value >> 32n === 0xffffn)
    return [24n, 16n, 8n, 0n].map((s) => String((value >> s) & 0xffn)).join(".");
  const groups = [112n, 96n, 80n, 64n].map((s) => ((value >> s) & 0xffffn).toString(16).padStart(4, "0"));
  return `${groups.join(":")}::/64`;
}

export function inCidr(ip: string, cidr: string, bits: number, ipBits: 32 | 128): boolean {
  const toBig = ipBits === 32 ? ipv4ToBig : ipv6ToBig;
  const ipVal = toBig(ip);
  const netVal = toBig(cidr);
  if (ipVal === null || netVal === null) return false;
  const shift = BigInt(ipBits - bits);
  return ipVal >> shift === netVal >> shift;
}

export function isCloudflareIp(ip: string): boolean {
  const host = stripZone(ip);
  const family = isIP(host);
  if (family === 4) {
    return CLOUDFLARE_V4.some((range) => {
      const [net, bits] = range.split("/");
      return inCidr(host, net, Number(bits), 32);
    });
  }
  if (family === 6) {
    if (host.startsWith("::ffff:") && host.includes(".")) {
      const v4 = host.slice(host.lastIndexOf(":") + 1);
      return CLOUDFLARE_V4.some((range) => {
        const [net, bits] = range.split("/");
        return inCidr(v4, net, Number(bits), 32);
      });
    }
    return CLOUDFLARE_V6.some((range) => {
      const [net, bits] = range.split("/");
      return inCidr(host, net, Number(bits), 128);
    });
  }
  return false;
}

function firstForwarded(header: string | null): string | null {
  if (!header) return null;
  const first = header.split(",")[0]?.trim();
  return first || null;
}

function isValidIp(ip: string): boolean {
  return isIP(stripZone(ip)) !== 0;
}

/**
 * Extracts a bare IP from a proxy header value that may include a TCP port
 * (e.g. CloudFront-Viewer-Address: "203.0.113.7:54321",
 * "2001:0db8:0000:0000:0000:0000:0000:0001:54321", or "[2001:db8::1]:54321").
 */
export function parseHeaderIp(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (isValidIp(s)) return stripZone(s);
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(s);
  if (bracketed) {
    const [, host, port] = bracketed;
    if ((!port || Number(port) <= 65535) && isValidIp(host)) return stripZone(host);
    return null;
  }
  const withPort = /^(.+):(\d{1,5})$/.exec(s);
  if (withPort) {
    const [, host, port] = withPort;
    if (Number(port) <= 65535 && isValidIp(host)) return stripZone(host);
  }
  return null;
}

export function isPrivateIp(ip: string): boolean {
  const h = stripZone(ip);
  return (
    h === "0.0.0.0" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h.startsWith("10.") ||
    h.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h.startsWith("fc") ||
    h.startsWith("fd")
  );
}

/** True for anything we can't sensibly ask a reputation API about: private
 * ranges, loopback, link-local, carrier-grade NAT, and non-IP junk. */
export function isNonRoutableIp(ip: string): boolean {
  const h = stripZone(ip);
  if (isIP(h) === 0) return true;
  if (isPrivateIp(h)) return true;
  if (h.startsWith("169.254.") || h.toLowerCase().startsWith("fe80:")) return true;
  // 100.64.0.0/10 — CGNAT, used by mobile carriers and some campus networks.
  if (inCidr(h, "100.64.0.0", 10, 32)) return true;
  return false;
}

/** Matches an IP against a bare address or a CIDR ("1.2.3.0/24", "2606:4700::/32").
 * Used by the IP allowlist, where mods enter either form. */
export function ipMatchesRule(ip: string, rule: string): boolean {
  const host = stripZone(ip);
  const trimmed = rule.trim();
  if (!trimmed) return false;

  const slash = trimmed.indexOf("/");
  if (slash === -1) return stripZone(trimmed) === host;

  const net = stripZone(trimmed.slice(0, slash));
  const bits = Number(trimmed.slice(slash + 1));
  const netFamily = isIP(net);
  if (!Number.isInteger(bits) || bits < 0 || netFamily === 0) return false;

  const ipFamily = isIP(host);
  // ::ffff:1.2.3.4 is normalised to dotted-quad by stripZone, so families match
  // directly here; a v4 rule never matches a real v6 address or vice versa.
  if (netFamily !== ipFamily) return false;
  const width = netFamily === 4 ? 32 : 128;
  if (bits > width) return false;
  return inCidr(host, net, bits, width);
}

export function realClientIp(req: FastifyRequest): string {
  const peer = req.socket?.remoteAddress ?? null;
  const cf = parseHeaderIp(req.headers["cf-connecting-ip"] as string | undefined);
  const xreal = parseHeaderIp(req.headers["x-real-ip"] as string | undefined);
  const cfViewer = parseHeaderIp(req.headers["cloudfront-viewer-address"] as string | undefined);
  const xff = parseHeaderIp(firstForwarded((req.headers["x-forwarded-for"] as string | undefined) ?? null));

  // Private first: the peer is Caddy on loopback for every request, and the
  // Cloudflare test parses fifteen ranges into BigInts before it can say no.
  const peerTrusted = !peer || isPrivateIp(peer) || isCloudflareIp(peer);
  if (peerTrusted) {
    if (cf) return cf;
    if (xreal) return xreal;
    if (cfViewer) return cfViewer;
    if (xff) return xff;
  }

  if (peer && isValidIp(peer)) return stripZone(peer);
  return (cf || xreal || cfViewer || xff || "0.0.0.0").trim();
}
