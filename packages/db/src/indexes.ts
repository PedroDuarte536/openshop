import { createHash } from "node:crypto";
import type { IndexSpec } from "./types.ts";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
// Names of collections and fields become part of statements, so every database checks them with these.
export function assertName(n: string) { if (!NAME.test(n)) throw new Error(`Invalid collection name: ${n}`); }
export function assertField(n: string) { if (!NAME.test(n) || n === "id") throw new Error(`Invalid field name: ${n}`); }
export function assertPath(n: string) { if (!PATH.test(n)) throw new Error(`Invalid field path: ${n}`); }

/** Index names say which group made them, so a group can be changed or dropped without touching the others. */
export const indexPrefix = (collection: string, group: string) => `os__${collection}__${group}__`;
export const indexName = (collection: string, group: string, s: IndexSpec) =>
  indexPrefix(collection, group) + createHash("sha256").update(JSON.stringify([s.fields, !!s.unique])).digest("hex").slice(0, 12);
