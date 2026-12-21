// Which theme the shop uses: look at one first, use it, go back. Installing one is for the owner (addons/routes.ts);
// choosing between those that are installed is for whoever designs pages.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ThemePage } from "@openshop/addons";
import type { Addons } from "../addons/service.ts";
import { AddonError } from "../addons/types.ts";
import { signToken, verifyClaims } from "../auth.ts";
import { CONFIG } from "../config.ts";
import { cleanLook, getSettings } from "../settings.ts";
import type { Addon } from "../addons/types.ts";
import type { Db } from "../types.ts";
import type { Site } from "./site.ts";

const NONE = "none", COOKIE = "os-preview";
export interface Preview { theme: Addon | null; version: string; look: boolean }

/** The theme someone is only looking at, from their cookie. The link that sets it was made in the backoffice. */
export async function previewOf(req: FastifyRequest, db: Db, secret: string): Promise<Preview | null> {
  const ticket = /(?:^|;\s*)os-preview=([\w.-]{20,600})/.exec(req.headers.cookie ?? "")?.[1], t = ticket ? verifyClaims(ticket, secret, "theme-preview") : null;
  if (!t || typeof t.v !== "string" || !/^[a-f0-9]{16}$/.test(t.v)) return null;
  const theme = t.sub === NONE ? null : await db.addons.get(t.sub);
  return theme || t.sub === NONE ? { theme, version: t.v, look: t.l === 1 } : null;
}

/** Public: the link from the backoffice opens the shop with the theme, for whoever has it, for a while. */
export function registerPreview(app: FastifyInstance, { secret }: { secret: string }) {
  app.get<{ Params: { ticket: string } }>("/shop-preview/:ticket", async (req, reply) => {
    const { ticket } = req.params, ok = ticket !== "end" && !!verifyClaims(ticket, secret, "theme-preview");
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer").header("set-cookie", `${COOKIE}=${ok ? ticket : ""}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ok ? CONFIG.site.previewMs / 1000 : 0}`);
    return reply.redirect("/", 302);
  });
}

const id = { type: ["string", "null"], maxLength: 80 } as const, bool = { type: "boolean" } as const;
const body = (properties: object, required: string[]) => ({ config: { perm: "pages.manage" as const }, schema: { body: { type: "object", additionalProperties: false, required, properties } } });

export function registerThemes(admin: FastifyInstance, { db, addons, site, secret, shopUrl }: { db: Db; addons: Addons; site: Site; secret: string; shopUrl?: string }) {
  const run = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try { return await fn(); }
    catch (e) { if (!(e instanceof AddonError)) throw e; return reply.code(e.status).send({ error: e.message, code: e.code, ...(e.issues.length ? { issues: e.issues } : {}) }); }
  };
  const view = async () => {
    const [settings, all] = await Promise.all([getSettings(db), db.addons.find({}, { sort: { installedAt: 1 } })]), themes = all.filter((a) => a.manifest.type === "theme"), current = themes.find((a) => a.enabled)?.id ?? null;
    const before = settings.themeBefore, name = (t: string | null) => (t === null ? null : themes.find((x) => x.id === t)?.manifest.name);
    return {
      current,
      items: themes.map((a) => { const t = a.manifest.theme!; return {
        id: a.id, name: a.manifest.name, description: a.manifest.description ?? null, version: a.manifest.version, developer: a.manifest.developer.name, inUse: a.id === current, look: t.look ? cleanLook({ ...settings.theme, ...t.look }) : null,
        draws: { layout: !!t.layout, pages: Object.keys(t.pages ?? {}) as ThemePage[] }, blocks: (a.manifest.storefront?.blocks ?? []).map((b) => b.title), hasSettings: !!a.settings?.length,
      }; }),
      // Not to a theme that was removed in the meantime, nor to what there is already.
      before: before && name(before.id) !== undefined && !(before.id === current && JSON.stringify(before.look) === JSON.stringify(settings.theme)) ? { id: before.id, name: name(before.id) ?? null, at: before.at, look: before.look } : null,
      look: settings.theme,
    };
  };
  admin.get("/api/themes", { config: { perm: "pages.manage" } }, view);

  admin.post("/api/themes/preview", body({ id, look: bool }, ["id"]), async (req, reply) => run(reply, async () => {
    const b = req.body as { id: string | null; look?: boolean }, theme = b.id === null ? null : await addons.themeSource(b.id);
    if (theme && theme.manifest.type !== "theme") throw new AddonError(`${theme.manifest.name} isn't a theme.`, "not_a_theme", 409);
    let version: string;
    try { version = await site.prepareTheme(theme); }
    catch (e) { throw new AddonError(`The shop's pages can't be made with ${theme?.manifest.name ?? "OpenShop's own look"}. Visitors notice nothing of this.`, "theme_failed", 422, [{ path: theme?.manifest.name ?? "OpenShop", message: (e as Error).message }]); }
    const path = `/shop-preview/${signToken(b.id ?? NONE, secret, CONFIG.site.previewMs / 1000, "theme-preview", { v: version, l: b.look ? 1 : 0 })}`;
    return { path, url: shopUrl ? `${shopUrl.replace(/\/$/, "")}${path}` : null };
  }));

  admin.put("/api/themes/current", body({ id, look: bool, back: bool }, []), async (req, reply) => run(reply, async () => {
    const b = req.body as { id?: string | null; look?: boolean; back?: boolean };
    if (b.id === undefined && !b.back) throw new AddonError("Say which theme to use.", "bad_request");
    await addons.useTheme(b.id ?? null, req.userId ?? "unknown", { look: b.look, back: b.back });
    await site.settled();
    return view();
  }));
}
