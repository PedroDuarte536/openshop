// The files of addons' backoffice pages. A page runs in a sandboxed frame: it has no origin of its own, so it can't read
// the backoffice's session, page or storage, and it can't send requests. It only talks to the backoffice by message
// (assets/addon-ui/sdk.js), which passes calls on to the addon's own code with the rights of whoever is signed in.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { isAddonFile } from "@openshop/addons";
import { signToken, verifyClaims } from "../auth.ts";
import type { Db } from "../types.ts";
import type { Addons } from "./service.ts";
import type { Addon } from "./types.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".map": "application/json; charset=utf-8",
};
/** Also when the address is opened directly, outside the backoffice: "sandbox" makes the browser treat it as a stranger. */
const CSP = "sandbox allow-scripts allow-forms allow-downloads allow-modals; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; webrtc 'block'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const TICKET_SECONDS = 12 * 3600;

/**
 * A browser can't send the session when it loads a frame, so the address itself says who may load it: it is signed, it
 * only opens these files of this version of this addon, and it runs out. It gives access to nothing else.
 */
export const uiTicket = (a: Addon, secret: string) => signToken(a.id, secret, TICKET_SECONDS, "addon-ui", { f: a.fingerprint.slice(0, 16) });

export function registerAddonUi(app: FastifyInstance, { db, addons, secret }: { db: Db; addons: Addons; secret: string }) {
  for (const [name, type] of [["sdk.js", TYPES[".js"]], ["sdk.css", TYPES[".css"]]]) {
    const body = readFileSync(new URL(`../../assets/addon-ui/${name}`, import.meta.url)), etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    app.get(`/api/addon-ui/${name}`, async (req, reply) => {
      reply.header("cache-control", "no-cache").header("etag", etag).header("access-control-allow-origin", "*");
      return req.headers["if-none-match"] === etag ? reply.code(304).send() : reply.type(type).send(body);
    });
  }

  app.get<{ Params: { ticket: string; "*": string } }>("/api/addon-ui/:ticket/*", async (req, reply) => {
    const none = () => reply.code(404).type("text/plain").send("Not found");
    const t = verifyClaims(req.params.ticket, secret, "addon-ui"), a = t && (await db.addons.get(t.sub)), file = req.params["*"];
    const folder = a?.manifest.backoffice?.folder;
    if (!a || !folder || !a.enabled || t.f !== a.fingerprint.slice(0, 16) || !isAddonFile(file) || !file.startsWith(`${folder}/`)) return none();
    // Not if someone edited the files since they were installed (and reviewed).
    if (!(await addons.filesAreRight(a))) return none();
    const path = join(addons.folderOf(a.id), file);
    if (!(await lstat(path).catch(() => null))?.isFile()) return none();
    return reply.header("content-security-policy", CSP).header("cache-control", "private, max-age=600").header("referrer-policy", "no-referrer")
      // The frame has no origin, so even its own module scripts and fonts count as coming from elsewhere.
      .header("access-control-allow-origin", "*").type(TYPES[extname(file).toLowerCase()] ?? "application/octet-stream").send(await readFile(path));
  });
}
