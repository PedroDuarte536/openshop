// Keys and passwords of addons, encrypted in the database. The key that opens them is kept outside it: in SECRETS_KEY,
// or in a file OpenShop creates the first time it is needed. A stolen database alone is then useless.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { ConfigError } from "../config.ts";

export interface SecretsConfig { key?: string; file: string }

export function createVault(cfg: SecretsConfig) {
  if (cfg.key !== undefined && cfg.key.length < 16) throw new ConfigError("SECRETS_KEY must have at least 16 characters (use a long random one)");
  let loaded: Promise<Buffer | null> | null = null;
  const derive = (text: string) => Buffer.from(hkdfSync("sha256", text.trim(), "", "openshop addon secrets", 32));
  const read = async () => { try { return derive(await readFile(cfg.file, "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; } };
  /** Null: there is no key yet, so nothing can have been encrypted with it either. */
  async function master(create: boolean): Promise<Buffer | null> {
    if (cfg.key !== undefined) return derive(cfg.key);
    let k = await (loaded ??= read());
    if (!k && create) {
      try { await writeFile(cfg.file, randomBytes(32).toString("base64url") + "\n", { flag: "wx", mode: 0o600 }); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
      console.warn(`Created ${cfg.file}: it opens the keys and passwords of your addons. Back it up separately from the database.`);
      loaded = read();
      k = await loaded;
    }
    if (!k) loaded = null;
    return k;
  }
  const idOf = (k: Buffer) => createHash("sha256").update("id").update(k).digest("hex").slice(0, 8);
  // The name is part of what is authenticated, so a value can't be moved to another addon or another setting.
  const aad = (addon: string, name: string) => Buffer.from(`${addon}/${name}`);

  return {
    async seal(addon: string, name: string, value: string): Promise<string> {
      const k = (await master(true))!, iv = randomBytes(12), c = createCipheriv("aes-256-gcm", k, iv);
      c.setAAD(aad(addon, name));
      const data = Buffer.concat([c.update(value, "utf8"), c.final()]);
      return `v1.${idOf(k)}.${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64url")}`;
    },
    /** Null when this server's key can't open it (another key, a restored backup): the owner has to type it again. */
    async open(addon: string, name: string, sealed: string): Promise<string | null> {
      const [v, kid, b64] = sealed.split("."), k = await master(false);
      if (v !== "v1" || !k || kid !== idOf(k) || !b64) return null;
      try {
        const b = Buffer.from(b64, "base64url"), d = createDecipheriv("aes-256-gcm", k, b.subarray(0, 12));
        d.setAAD(aad(addon, name));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
      } catch { return null; }
    },
  };
}
export type Vault = ReturnType<typeof createVault>;
