// The owner's Database screen: which database the shop uses, trying another one, and moving to it.
import type { FastifyInstance, FastifyReply } from "fastify";
import { AddonError } from "../addons/types.ts";
import type { Addons } from "../addons/service.ts";
import { strictValidator } from "../strict.ts";
import type { Db } from "../types.ts";
import type { Database, Target } from "./database.ts";

const text = { type: "string", maxLength: 10_000 } as const;
const target = { driver: { type: "string", maxLength: 80 }, values: { type: "object" }, secrets: { type: "object", additionalProperties: text, maxProperties: 20 } } as const;
const schema = (more: object = {}) => ({ type: "object", required: ["driver", "values"], additionalProperties: false, properties: { ...target, ...more } });

export function registerDatabaseAdmin(admin: FastifyInstance, { db, database, addons }: { db: Db; database: Database | null; addons: Addons }) {
  const sudo = { config: { perm: "sudo" as const } };
  const run = async (reply: FastifyReply, fn: (d: Database) => Promise<unknown>) => {
    if (!database) return reply.code(409).send({ error: "This server was started without a choice of databases.", code: "not_available" });
    try { return await fn(database); }
    catch (e) { if (e instanceof AddonError) return reply.code(e.status).send({ error: e.message, code: e.code, ...(e.fields ? { fields: e.fields } : {}) }); throw e; }
  };
  // Those that were installed. The ones that come with OpenShop are always there.
  const view = async (d: Database) => d.view((await db.addons.find({}, { sort: { id: 1 } })).filter((a) => a.manifest.type === "database").map((a) => a.id));

  admin.get("/api/database", sudo, async (_req, reply) => run(reply, view));
  // Opens it, tries what OpenShop needs, and says what is in it. Changes nothing.
  admin.post("/api/database/check", { ...sudo, validatorCompiler: strictValidator, schema: { body: schema() } }, async (req, reply) => run(reply, (d) => d.check(req.body as Target)));
  // `replace`: the shop that is in it already will be deleted.
  admin.post("/api/database/move", { ...sudo, validatorCompiler: strictValidator, schema: { body: schema({ replace: { type: "boolean" } }) } }, async (req, reply) => run(reply, async (d) => {
    await d.start(req.body as Target & { replace?: boolean }, req.staff!.id, addons.indexes);
    return reply.code(202).send(await view(d));
  }));
  admin.post("/api/database/cancel", sudo, async (_req, reply) => run(reply, async (d) => { await d.cancel(); return view(d); }));
}
