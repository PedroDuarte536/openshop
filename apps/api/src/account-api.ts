import type { FastifyInstance, FastifyReply } from "fastify";
import { PASSWORD_MAX, policyRules } from "@openshop/iam";
import { verifyPassword } from "./auth.ts";
import type { Accounts } from "./accounts.ts";
import { CONFIG } from "./config.ts";
import { FailureLimiter } from "./limiter.ts";
import { getSecurity, passwordIssues } from "./security.ts";
import type { Db } from "./types.ts";

// Signing in and out in the shop. Accounts are made by the shop's owner: there is no sign-up and no email. The customer
// opens the one-time link the owner shared, sets a password, and is signed in.
const text = (maxLength: number) => ({ type: "string", maxLength }) as const;
const body = (properties: object, required: string[]) => ({ schema: { body: { type: "object", additionalProperties: false, required, properties } } });

export function registerAccountApi(app: FastifyInstance, { db, accounts }: { db: Db; accounts: Accounts }) {
  const logins = new FailureLimiter(CONFIG.accounts.loginMaxFailures, CONFIG.accounts.loginWindowMs);
  const personal = (reply: FastifyReply) => reply.header("cache-control", "private, no-store");

  app.post("/api/shop/account/login", body({ email: text(254), password: text(PASSWORD_MAX) }, ["email", "password"]), async (req, reply) => {
    personal(reply);
    const b = req.body as { email: string; password: string }, email = b.email.trim().toLowerCase();
    const keys = [`ip:${req.ip}`, `email:${email}`];
    if (logins.blocked(keys)) return reply.code(429).send({ error: "Too many attempts. Please wait a few minutes and try again." });
    const [c] = email ? await db.customers.find({ email }, { limit: 1 }) : [];
    const activated = !!(c?.passwordHash && c.activatedAt);
    // Always verify a real hash, so the response time doesn't reveal which emails have accounts.
    const ok = await verifyPassword(b.password, activated ? c!.passwordHash! : await accounts.dummyHash);
    if (!activated || !ok) { logins.fail(keys); return reply.code(401).send({ error: "That email and password don't match." }); }
    logins.clear([`email:${email}`]);
    accounts.signIn(reply, c!);
    return { name: c!.name, email: c!.email };
  });

  app.post("/api/shop/account/logout", body({ everywhere: { type: "boolean" } }, []), async (req, reply) => {
    personal(reply);
    const account = (req.body as { everywhere?: boolean }).everywhere ? await accounts.account(req) : null;
    if (account) await db.customers.updateWhere(account.customer.id, {}, { inc: { sessionVersion: 1 } });
    accounts.signOut(reply);
    return { ok: true };
  });

  // One-time links from the owner: /shop/account/activate/<token> and /shop/account/reset/<token>.
  type Link = { Params: { purpose: string; token: string } };
  const open = async ({ purpose, token }: Link["Params"]) => {
    const link = purpose === "activate" || purpose === "reset" ? await accounts.findLink(token, purpose) : null;
    const customer = link && (await db.customers.get(link.customerId));
    return link && customer ? { link, customer } : null;
  };
  const gone = (reply: FastifyReply) => reply.code(410).send({ error: "This link is no longer valid." });
  app.get<Link>("/api/shop/account/links/:purpose/:token", async (req, reply) => {
    personal(reply);
    const l = await open(req.params);
    if (!l) return gone(reply);
    const policy = (await getSecurity(db)).passwordPolicy.customers;
    return { email: l.customer.email, rules: policyRules(policy), minLength: policy.minLength };
  });
  app.post<Link>("/api/shop/account/links/:purpose/:token", body({ password: { type: "string" } }, ["password"]), async (req, reply) => {
    personal(reply);
    const l = await open(req.params);
    if (!l) return gone(reply);
    const { password } = req.body as { password: string }, issues = await passwordIssues(db, "customers", password, l.customer.email);
    if (issues.length) return reply.code(400).send({ error: issues.map((i) => i.message).join(" ") });
    const updated = await accounts.setPassword(l.link, password);
    if (!updated) return gone(reply);
    accounts.signIn(reply, updated);
    return { name: updated.name, email: updated.email };
  });
}
