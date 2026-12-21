// Addon routes. Managing addons is for the owner only: one can affect the whole shop. Their pages in the backoffice are
// for the staff the manifest names.
import type { FastifyInstance, FastifyReply } from "fastify";
import { ADDON_API_VERSION } from "@openshop/addons";
import { satisfies } from "@openshop/iam";
import { CONFIG } from "../config.ts";
import { strictValidator } from "../strict.ts";
import type { Collection } from "@openshop/db";
import type { Db } from "../types.ts";
import type { Requirement } from "@openshop/iam";
import type { RecordType } from "@openshop/addons";
import type { Authorizer } from "../authorize.ts";
import type { Addons } from "./service.ts";
import { AddonError, type AddonConfig, type AddonSource } from "./types.ts";
import { uiTicket } from "./ui.ts";

const sudo = { config: { perm: "sudo" as const } };
// A zip in JSON is base64: four characters for every three bytes.
const MAX_BASE64 = Math.ceil(CONFIG.addons.maxZipBytes / 3) * 4;
const upload = { validatorCompiler: strictValidator, bodyLimit: MAX_BASE64 + 64 * 1024 };
const source = { zip: { type: "string", minLength: 1 }, folder: { type: "string", minLength: 1, maxLength: 80 } } as const;
const reviewSchema = { type: "object", additionalProperties: false, properties: source } as const;
const installSchema = {
  type: "object", additionalProperties: false,
  properties: { ...source, accept: { type: "array", maxItems: 200, items: { type: "string", maxLength: 300 } }, fingerprint: { type: "string", maxLength: 64 } },
} as const;
const settingsSchema = {
  type: "object", additionalProperties: false, required: ["values", "version"],
  properties: { values: { type: "object", maxProperties: 60 }, secrets: { type: "object", maxProperties: 60, additionalProperties: { type: ["string", "null"], maxLength: 10_000 } }, version: { type: "integer" }, skipCheck: { type: "boolean" } },
} as const;
interface Body { zip?: string; folder?: string; accept?: string[]; fingerprint?: string }

function sourceOf(b: Body): AddonSource {
  if ((b.zip === undefined) === (b.folder === undefined)) throw new AddonError("Send either a zip (base64) or the name of a folder.", "bad_request");
  if (b.folder !== undefined) return { folder: b.folder };
  if (b.zip!.length > MAX_BASE64) throw new AddonError(`The zip is too big (at most ${CONFIG.addons.maxZipBytes / 1024 / 1024} MB).`, "too_big", 413);
  if (b.zip!.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b.zip!)) throw new AddonError("The zip must be plain base64.", "bad_request");
  return { zip: Buffer.from(b.zip!, "base64") };
}

/** What it takes to see a record: a panel on its page never shows more than the page does. */
const SEE: Record<RecordType, Requirement> = { order: "orders.view", product: "catalog.view", customer: "customers.view" };

export function registerAddonAdmin(admin: FastifyInstance, { db, config, addons, authz, secret }: { db: Db; config: AddonConfig; addons: Addons; authz: Authorizer; secret: string }) {
  const recordsOf = (r: RecordType) => ({ order: db.orders, product: db.products, customer: db.customers })[r] as unknown as Collection;
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: "not found" });
  const run = async <T>(reply: FastifyReply, fn: () => Promise<T>) => {
    try { return await fn(); }
    catch (e) {
      if (!(e instanceof AddonError)) throw e;
      return reply.code(e.status).send({ error: e.message, code: e.code, ...(e.issues.length ? { issues: e.issues } : {}), ...(e.risks ? { risks: e.risks } : {}), ...(e.fields ? { fields: e.fields } : {}) });
    }
  };

  admin.get("/api/addons", sudo, async () => ({
    ...(await addons.list()), apiVersion: ADDON_API_VERSION, developerMode: config.developerMode, maxZipMb: CONFIG.addons.maxZipBytes / 1024 / 1024, folder: config.dir,
  }));
  admin.get<{ Params: { id: string } }>("/api/addons/:id", sudo, async (req, reply) => (await addons.get(req.params.id)) ?? notFound(reply));

  // What a package is and asks for. Changes nothing.
  admin.post("/api/addons/review", { ...sudo, ...upload, schema: { body: reviewSchema } }, async (req, reply) => run(reply, () => addons.review(sourceOf(req.body as Body))));

  // Install or upgrade. 409 "risks_not_accepted" lists what `accept` must name.
  admin.post("/api/addons", { ...sudo, ...upload, schema: { body: installSchema } }, async (req, reply) =>
    run(reply, async () => {
      const b = req.body as Body;
      const r = await addons.install(sourceOf(b), { accept: b.accept, fingerprint: b.fingerprint, user: req.staff!.id });
      return reply.code(r.created ? 201 : 200).send({ ...r.addon, notice: r.notice });
    }));

  // Its data stays (and can be erased later) unless ?eraseData=true. `notice`: its own clean-up failed.
  admin.delete<{ Params: { id: string }; Querystring: { eraseData?: string } }>("/api/addons/:id", sudo, async (req, reply) => run(reply, () => addons.uninstall(req.params.id, { eraseData: req.query.eraseData === "true", user: req.staff!.id })));
  admin.delete<{ Params: { id: string } }>("/api/addons/:id/data", sudo, async (req, reply) => run(reply, async () => { await addons.eraseKept(req.params.id, req.staff!.id); return reply.code(204).send(); }));

  admin.post<{ Params: { id: string } }>("/api/addons/:id/enable", sudo, async (req, reply) => run(reply, () => addons.enable(req.params.id, req.staff!.id)));
  admin.post<{ Params: { id: string } }>("/api/addons/:id/disable", sudo, async (req, reply) => run(reply, () => addons.disable(req.params.id, req.staff!.id)));

  admin.get<{ Params: { id: string } }>("/api/addons/:id/settings", sudo, async (req, reply) => run(reply, () => addons.settings(req.params.id)));
  admin.put<{ Params: { id: string } }>("/api/addons/:id/settings", { ...sudo, validatorCompiler: strictValidator, schema: { body: settingsSchema } }, async (req, reply) =>
    run(reply, () => addons.saveSettings(req.params.id, req.body as { values: object; secrets?: Record<string, string | null>; version: number; skipCheck?: boolean }, req.staff!.id)));

  // Places in the shop where its blocks appear by themselves.
  admin.put<{ Params: { id: string } }>("/api/addons/:id/slots", { ...sudo, validatorCompiler: strictValidator, schema: { body: { type: "object", additionalProperties: false, required: ["off"], properties: { off: { type: "array", maxItems: 20, items: { type: "string", maxLength: 80 } } } } } }, async (req, reply) => run(reply, () => addons.setSlots(req.params.id, (req.body as { off: string[] }).off, req.staff!.id)));

  // ---- its pages, for the staff they are meant for
  const mayOpen = (v: { on: RecordType | null; permission?: "owner" | Requirement }): Requirement[] => [
    ...(v.on ? [SEE[v.on]] : []), v.permission === "owner" || (!v.permission && !v.on) ? "sudo" : v.permission ?? SEE[v.on!],
  ];
  type Button = Awaited<ReturnType<Addons["inLists"]>>["buttons"][number];
  /** One that opens a screen is only for those who may open that. */
  const mayPress = (b: Button): Requirement[] => { const s = b.opens && b.addon.manifest.backoffice!.screens!.find((x) => x.id === b.opens); return [...mayOpen(b), ...(s ? mayOpen({ ...s, on: null }) : [])]; };
  admin.get("/api/addon-views", { config: { perm: "authenticated" as const } }, async (req) => {
    const may = (needs: Requirement[]) => needs.every((p) => satisfies(req.staff, p)), { buttons, lists } = await addons.inLists();
    return { views: (await addons.views()).filter((v) => may(mayOpen(v))).map((v) => ({
      addon: v.addon.id, name: v.addon.manifest.name, kind: v.kind, id: v.id, title: v.title, on: v.on, version: v.addon.fingerprint.slice(0, 16), url: `/api/addon-ui/${uiTicket(v.addon, secret)}/${v.file.split("/").map(encodeURIComponent).join("/")}`,
    })),
      buttons: buttons.filter((b) => may(mayPress(b))).map((b) => ({ addon: b.addon.id, name: b.addon.manifest.name, id: b.id, title: b.title, on: b.on, action: !!b.action, opens: b.opens ?? null })),
      lists: lists.filter((l) => may([SEE[l.on]])).map((l) => ({ addon: l.addon.id, name: l.addon.manifest.name, on: l.on, columns: l.columns, filters: l.filters })) };
  });
  admin.post<{ Params: { addon: string; button: string } }>("/api/addon-buttons/:addon/:button", {
    config: { perm: "authenticated" as const }, validatorCompiler: strictValidator,
    schema: { body: { type: "object", additionalProperties: false, required: ["ids"], properties: { ids: { type: "array", minItems: 1, maxItems: CONFIG.addons.runtime.maxSelected, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 200 } } } } },
  }, async (req, reply) => run(reply, async () => {
    const { ids } = req.body as { ids: string[] }, b = (await addons.inLists()).buttons.find((x) => x.addon.id === req.params.addon && x.id === req.params.button);
    if (!b) throw new AddonError("This button isn't available: the addon is off or has been removed.", "not_found", 404);
    for (const p of mayPress(b)) if (!(await authz.allow(req, reply, p))) return reply;
    if ((await recordsOf(b.on).count({ id: { $in: ids } })) !== ids.length) throw new AddonError(`Some of these ${b.on}s aren't there any more. Reload the page and select them again.`, "not_found", 404);
    return { message: await addons.press(b.addon.id, b.id, ids, { name: req.staff!.name, owner: req.staff!.sudo }) };
  }));
  // A page asks its addon's code to do something. `record`: the one whose page the panel is on.
  admin.post<{ Params: { addon: string; view: string } }>("/api/addon-views/:addon/:view/call", {
    config: { perm: "authenticated" as const }, validatorCompiler: strictValidator,
    schema: { body: { type: "object", additionalProperties: false, required: ["action"], properties: { action: { type: "string", maxLength: 40 }, input: {}, recordId: { type: ["string", "null"], maxLength: 200 } } } },
  }, async (req, reply) => run(reply, async () => {
    const b = req.body as { action: string; input?: unknown; recordId?: string | null }, v = (await addons.views()).find((x) => x.addon.id === req.params.addon && x.id === req.params.view);
    if (!v) throw new AddonError("This page isn't available: the addon is off or has been removed.", "not_found", 404);
    for (const p of mayOpen(v)) if (!(await authz.allow(req, reply, p))) return reply;
    let record: { type: string; id: string } | null = null;
    if (v.on) {
      if (!b.recordId || !(await recordsOf(v.on).get(b.recordId))) throw new AddonError(`There is no such ${v.on}.`, "not_found", 404);
      record = { type: v.on, id: b.recordId };
    }
    return { value: await addons.action(v.addon.id, v.id, b.action, b.input, { name: req.staff!.name, owner: req.staff!.sudo, record }) };
  }));

  // What it says and does, for the owner and the addon's developer.
  admin.get<{ Params: { id: string } }>("/api/addons/:id/log", sudo, async (req) => ({ items: await addons.log(req.params.id) }));
  admin.get<{ Params: { id: string } }>("/api/addons/:id/events", sudo, async (req) => addons.deliveries.list(req.params.id));
  admin.post<{ Params: { id: string } }>("/api/addons/:id/events/retry", sudo, async (req) => ({ retried: await addons.deliveries.retry(req.params.id) }));
}
