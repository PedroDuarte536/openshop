import { existsSync } from "node:fs";
import { join } from "node:path";
import { SqliteDataStore } from "./store.ts";

/** @type {import("@openshop/db").DatabaseDriver} */
export default {
  async open({ settings, dir }) {
    // `path`: from the server's environment (DB_PATH). The backoffice can only name files in one folder.
    const file = String(settings.file ?? "openshop.db");
    if (settings.path) return { store: new SqliteDataStore(String(settings.path)), about: `the file ${settings.path}` };
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.(db|sqlite|sqlite3)$/.test(file)) throw new Error("The name of the file needs letters, digits, dots or dashes, and .db or .sqlite at the end");
    const path = join(dir, file), isNew = !existsSync(path);
    const store = new SqliteDataStore(path);
    return { store, about: `the ${isNew ? "new " : ""}file ${file}` };
  },
};
