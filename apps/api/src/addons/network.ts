// Requests an addon makes. Its process has no network: it asks the shop, which only contacts the hosts the owner saw in
// the manifest, never the server's own network unless that was declared (and accepted), and adds secrets itself.
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { isInternalHost } from "@openshop/addons";
import { isPublicAddress, type Resolver } from "../catalogue/import/remote.ts";
import { CONFIG } from "../config.ts";
import { refuse } from "./types.ts";

const R = CONFIG.addons.runtime;
export interface NetworkOptions { resolve?: Resolver; allowAddress?: (ip: string, family: number) => boolean; ca?: string }
export interface AddonRequest { method?: unknown; headers?: unknown; body?: unknown; basicAuth?: unknown; timeoutMs?: unknown }
export interface AddonResponse { status: number; headers: [string, string][]; base64: string }

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
/** Decided by the connection, not by the addon. */
const OWN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "te", "trailer", "expect", "keep-alive", "proxy-authorization", "proxy-connection"]);

/** The manifest entry that allows this address, or null. Ports other than the usual one have to be declared. */
export function allowedBy(url: URL, hosts: string[]): string | null {
  const port = url.port, name = url.hostname.toLowerCase();
  return hosts.find((h) => {
    if (h === "*") return !port && !isInternalHost(name);
    const [host, p = ""] = h.split(":");
    if (p !== port && !(p === (url.protocol === "https:" ? "443" : "80") && !port)) return false;
    return host.startsWith("*.") ? name.endsWith(host.slice(1)) && name.length > host.length - 1 : name === host;
  }) ?? null;
}

export async function addonFetch(raw: string, o: AddonRequest, hosts: string[], secret: (name: string) => Promise<string>, net: NetworkOptions = {}): Promise<AddonResponse> {
  if (!URL.canParse(raw)) throw refuse("That isn't a valid address", "network");
  const url = new URL(raw);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw refuse("Only https:// addresses without a user name are possible", "network");
  const entry = allowedBy(url, hosts);
  if (!entry) throw refuse(`The manifest doesn't list ${url.host} in capabilities.network`, "forbidden");
  const internal = entry !== "*" && isInternalHost(entry);
  if (url.protocol === "http:" && !internal) throw refuse("Addresses on the internet need https://", "network");

  // Secrets go in after the host was checked, so a secret can never decide where a request goes.
  const fill = async (text: string, encode = false) => {
    let out = "", at = 0;
    for (const m of text.matchAll(/\{\{secret:([a-zA-Z0-9]+)\}\}/g)) { const v = await secret(m[1]); out += text.slice(at, m.index) + (encode ? encodeURIComponent(v) : v); at = m.index + m[0].length; }
    return out + text.slice(at);
  };
  const path = await fill(decodeBraces(`${url.pathname}${url.search}`), true);
  const method = String(o.method ?? "GET").toUpperCase();
  if (!METHODS.includes(method)) throw refuse(`${method} isn't possible`, "network");
  const headers: Record<string, string> = { "user-agent": "OpenShop-addon/1" };
  for (const [k, v] of Object.entries((o.headers ?? {}) as Record<string, unknown>)) {
    const name = k.toLowerCase();
    if (OWN_HEADERS.has(name)) continue;
    const value = await fill(String(v));
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\0\r\n]/.test(value)) throw refuse(`The header ${JSON.stringify(k)} isn't valid`, "network");
    headers[name] = value;
  }
  const basic = o.basicAuth as { user?: unknown; password?: unknown } | undefined;
  if (basic) headers.authorization = `Basic ${Buffer.from(`${await fill(String(basic.user ?? ""))}:${await fill(String(basic.password ?? ""))}`).toString("base64")}`;
  const b = o.body as string | { base64?: string } | null | undefined;
  if (b != null && typeof b !== "string" && typeof b.base64 !== "string") throw refuse("The body must be text or bytes (use JSON.stringify for objects)", "network");
  const body = b == null ? null : typeof b === "string" ? Buffer.from(await fill(b)) : Buffer.from(b.base64!, "base64");
  if (body && body.length > R.maxRequestBytes) throw refuse("The request is too big", "network");

  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addrs: { address: string; family: number }[];
  const timeoutMs = Math.min(Math.max(Number(o.timeoutMs) || R.fetchMs, 100), R.maxFetchMs);
  try {
    const all = isIP(host) ? [{ address: host, family: isIP(host) }] : await (net.resolve ?? ((h) => dnsLookup(h, { all: true, verbatim: true })))(host);
    if (!all.length) throw new Error();
    // A public name that (also) points into the server's network is refused as a whole.
    if (!internal && all.some((a) => !(net.allowAddress ?? isPublicAddress)(a.address, a.family))) throw refuse(`${host} points to a private network`, "forbidden");
    addrs = all;
  } catch (e) { throw (e as { code?: string }).code === "forbidden" ? e : refuse(`${host} can't be found`, "network"); }
  // Connect only to addresses that were checked, trying them in the order the name gave them (a name can list an IPv6
  // address first while the service listens on IPv4 only, as "localhost" does on many machines).
  const pinned: LookupFunction = (_h, opts, cb) => { if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: object[]) => void)(null, addrs); else cb(null, addrs[0].address, addrs[0].family); };

  return new Promise<AddonResponse>((ok, no) => {
    const fail = (m: string, code = "network") => { no(refuse(m, code)); req.destroy(); };
    const req = (url.protocol === "https:" ? https : http).request({
      host, port: url.port || undefined, path, method, headers: { ...headers, ...(body ? { "content-length": String(body.length) } : {}) }, lookup: pinned, agent: false,
      ...(url.protocol === "https:" ? { servername: isIP(host) ? undefined : host, ...(net.ca ? { ca: net.ca } : {}) } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > R.maxResponseBytes) fail("The answer is too big"); else chunks.push(c); });
      res.on("end", () => { clearTimeout(t); ok({ status: res.statusCode ?? 0, headers: Object.entries(res.headers).flatMap(([k, v]) => (v === undefined ? [] : ([] as string[]).concat(v).map((x) => [k, x] as [string, string]))), base64: Buffer.concat(chunks).toString("base64") }); });
      res.on("error", () => fail("The connection broke off"));
    });
    const t = setTimeout(() => fail(`${host} didn't answer within ${timeoutMs / 1000} seconds`, "timeout"), timeoutMs);
    req.on("error", (e) => { clearTimeout(t); no(refuse(`${host} can't be reached (${(e as NodeJS.ErrnoException).code ?? e.message})`, "network")); });
    req.end(body ?? undefined);
  });
}
/** URL parsing percent-encodes the braces of a placeholder; only those are turned back. */
const decodeBraces = (s: string) => s.replace(/%7B%7Bsecret:([a-zA-Z0-9]+)%7D%7D/gi, "{{secret:$1}}");
