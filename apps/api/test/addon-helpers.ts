// Builds addon packages (also hostile ones) and a small npm registry, so the addon tests need neither files nor network.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32, deflateRawSync, gzipSync, inflateRawSync } from "node:zlib";

export const manifest = (over: Record<string, unknown> = {}) => ({ manifestVersion: 1, id: "acme.parcel", type: "extension", name: "Acme Parcel", version: "1.0.0", developer: { name: "Acme" }, openshop: "^0.2.0", main: "index.js", ...over });
export type Files = Record<string, string | Buffer>;
export const addonFiles = (over: Record<string, unknown> = {}, files: Files = {}): Files => ({ "openshop.addon.json": JSON.stringify(manifest(over)), "index.js": "export default {};", ...files });

/** A zip file. `symlink` marks entries as links; `claim` overrides the size an entry declares. */
export function zip(files: Files | [string, string | Buffer][], opts: { symlink?: string[]; claim?: Record<string, number>; encrypted?: boolean } = {}): Buffer {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of Array.isArray(files) ? files : Object.entries(files)) {
    const data = Buffer.from(value), body = deflateRawSync(data), n = Buffer.from(name), size = opts.claim?.[name] ?? data.length, flags = 0x800 | (opts.encrypted ? 1 : 0);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(flags, 6); l.writeUInt16LE(8, 8); l.writeUInt32LE(crc32(data), 14); l.writeUInt32LE(body.length, 18); l.writeUInt32LE(size, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE((3 << 8) | 20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(data), 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(((opts.symlink?.includes(name) ? 0o120777 : 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    local.push(l, n, body); central.push(c, n);
    offset += 30 + n.length + body.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22), count = central.length / 2;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}
/** What a zip made by `zip()` holds: each file's name and bytes, whatever the compressed bytes look like. */
export function entries(z: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const end = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = z.readUInt32LE(end + 16);
  for (let i = z.readUInt16LE(end + 10); i > 0; i--) {
    const compressed = z.readUInt32LE(at + 20), n = z.readUInt16LE(at + 28), m = z.readUInt16LE(at + 30), k = z.readUInt16LE(at + 32), local = z.readUInt32LE(at + 42);
    const start = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28);
    out.set(z.toString("utf8", at + 46, at + 46 + n), inflateRawSync(z.subarray(start, start + compressed)));
    at += 46 + n + m + k;
  }
  return out;
}
export const b64 = (b: Buffer) => b.toString("base64");

function tgz(files: Record<string, string>): Buffer {
  const out: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const h = Buffer.alloc(512), data = Buffer.from(text);
    h.write(`package/${name}`, 0); h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116); h.write(data.length.toString(8).padStart(11, "0") + "\0", 124); h.write("00000000000\0", 136); h.write("        ", 148); h.write("0", 156); h.write("ustar\0" + "00", 257);
    h.write([...h].reduce((a, x) => a + x, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    out.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...out, Buffer.alloc(1024)]));
}

export interface Vulnerable { id: number; url: string; title: string; severity: string; vulnerable_versions: string }
/** A registry with a few packages. `advisories` null: it has no audit service, like many private ones. */
export async function registry(packages: Record<string, Record<string, Record<string, string>>>, advisories: Record<string, Vulnerable[]> | null = {}) {
  const tarballs = new Map<string, Buffer>(), requests: string[] = [];
  const state = { advisories, down: false };
  for (const [name, versions] of Object.entries(packages)) for (const [v, files] of Object.entries(versions)) tarballs.set(`/${name}/-/${name.split("/").pop()}-${v}.tgz`, tgz({ "package.json": JSON.stringify({ name, version: v, main: "index.js" }), ...files }));
  const server = createServer((req, res) => {
    const url = decodeURIComponent(req.url!);
    requests.push(`${req.method} ${url}`);
    if (state.down) { res.statusCode = 503; return res.end(); }
    if (url.endsWith("/security/advisories/bulk")) {
      if (!state.advisories) { res.statusCode = 405; return res.end(); }
      req.resume();
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify(state.advisories));
    }
    const t = tarballs.get(url);
    if (t) return res.end(t);
    const versions = packages[url.slice(1)];
    if (!versions) { res.statusCode = 404; return res.end("{}"); }
    res.setHeader("content-type", "application/json");
    const latest = Object.keys(versions).at(-1);
    res.end(JSON.stringify({ name: url.slice(1), "dist-tags": { latest }, versions: Object.fromEntries(Object.keys(versions).map((v) => [v, { name: url.slice(1), version: v, dist: { tarball: `${base}${url.slice(1)}/-/${url.split("/").pop()}-${v}.tgz` } }])) }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  /** package.json and package-lock.json for these packages, pinned the way npm writes them. */
  const lockFor = (deps: Record<string, string>, patch: (entry: Record<string, unknown>, packages: Record<string, Record<string, unknown>>) => void = () => undefined): Files => {
    const entries: Record<string, Record<string, unknown>> = { "": { name: "addon", version: "1.0.0", dependencies: deps } };
    for (const [name, v] of Object.entries(deps)) {
      const path = `/${name}/-/${name.split("/").pop()}-${v}.tgz`;
      entries[`node_modules/${name}`] = { version: v, resolved: `https://registry.npmjs.org${path}`, integrity: `sha512-${createHash("sha512").update(tarballs.get(path) ?? "").digest("base64")}` };
    }
    const first = entries[`node_modules/${Object.keys(deps)[0]}`];
    patch(first, entries);
    return { "package.json": JSON.stringify({ name: "addon", version: "1.0.0", dependencies: deps }), "package-lock.json": JSON.stringify({ name: "addon", version: "1.0.0", lockfileVersion: 3, requires: true, packages: entries }) };
  };
  return { url: base, requests, state, lockFor, close: () => new Promise((ok) => { server.close(ok); server.closeAllConnections(); }) };
}
