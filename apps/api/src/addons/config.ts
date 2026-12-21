import { resolve } from "node:path";
import { ConfigError } from "../config.ts";
import { parseBlocked } from "./dependencies.ts";
import type { AddonConfig } from "./types.ts";

/** The addon settings of this server, from its environment. A wrong value stops the server with a clear message. */
export function addonConfig(vars: Record<string, string | undefined> = process.env): AddonConfig {
  const v = (name: string) => vars[name]?.trim() || undefined;
  const oneOf = <T extends string>(name: string, allowed: readonly T[], fallback: T): T => {
    const x = v(name);
    if (x === undefined) return fallback;
    if (!allowed.includes(x as T)) throw new ConfigError(`${name} must be one of: ${allowed.join(", ")} (got "${x}")`);
    return x as T;
  };
  const registry = v("ADDON_NPM_REGISTRY"), userconfig = v("ADDON_NPM_CONFIG");
  if (registry && !/^https?:\/\/[^\s]+$/.test(registry)) throw new ConfigError(`ADDON_NPM_REGISTRY must be an address such as https://npm.your.company/ (got "${registry}")`);
  return {
    dir: resolve(v("ADDONS_DIR") ?? "addons"),
    developerMode: oneOf("ADDON_DEVELOPER_MODE", ["true", "false"], "false") === "true",
    npm: { registry, userconfig: userconfig && resolve(userconfig), blocked: parseBlocked(v("ADDON_NPM_BLOCK")), audit: oneOf("ADDON_NPM_AUDIT", ["warn", "block", "off"], "warn") },
    secrets: { key: v("SECRETS_KEY"), file: resolve(v("SECRETS_KEY_FILE") ?? "secrets.key") },
  };
}
