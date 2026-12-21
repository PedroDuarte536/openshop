// An addon's own data: its tables, and its values on orders, products and customers. All of it is named after the
// addon, so no two addons can touch each other's, and everything can be found again to erase it.
import { BatchError, DuplicateKeyError, type BatchOp, type Doc, type Filter, type FindOptions } from "@openshop/db";
import { checkValue, RECORDS, recordFields, type AddonManifest, type Field, type RecordType, valueText } from "@openshop/addons";
import { CONFIG } from "../config.ts";
import type { Db } from "../types.ts";
import { refuse } from "./types.ts";

const R = CONFIG.addons.runtime;
type Stored = Pick<AddonManifest, "id" | "storage">;
const tag = (id: string) => id.replace(".", "_"); // ids have no underscores, so no two addons share a tag
const tableOf = (id: string, name: string) => `addon_${tag(id)}__${name}`;
const RECORD_TABLE: Record<RecordType, string> = { order: "orders", product: "products", customer: "customers" };
// Each value is a field of its own on the record: two addons, or two values of one addon, never overwrite each other.
export const fieldOf = (id: string, key: string) => `x_${tag(id)}__${key}`;
export const isAddonField = (k: string) => /^x_[a-z0-9]+_[a-z0-9]+__/.test(k);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const OPERATORS = ["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in"];
const scalar = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

/** Only the comparisons every database has, on plain values: nothing else reaches a query. */
export function checkFilter(raw: unknown): Filter {
  if (raw === undefined || raw === null) return {};
  if (!isObject(raw)) throw refuse("A filter must be an object", "invalid");
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/.test(k)) throw refuse(`Filters can't use ${JSON.stringify(k)}`, "invalid");
    const ok = scalar(v) || (isObject(v) && Object.keys(v).length > 0 && Object.entries(v).every(([op, x]) => OPERATORS.includes(op) && (op === "$in" ? Array.isArray(x) && x.length <= 1000 && x.every(scalar) : scalar(x))));
    if (!ok) throw refuse(`The filter for ${k} isn't possible. Use a value, or ${OPERATORS.join(", ")}`, "invalid");
  }
  return raw as Filter;
}
export function checkFind(raw: unknown, max: number): FindOptions {
  const o = isObject(raw) ? raw : {};
  const int = (v: unknown, d: number, hi: number) => (v === undefined ? d : Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, hi) : (() => { throw refuse("limit and skip must be whole numbers", "invalid"); })());
  const sort = o.sort === undefined ? undefined : isObject(o.sort) && Object.entries(o.sort).every(([k, v]) => /^[A-Za-z][A-Za-z0-9_.]*$/.test(k) && (v === 1 || v === -1)) ? (o.sort as Record<string, 1 | -1>) : (() => { throw refuse("sort must be like { createdAt: -1 }", "invalid"); })();
  return { limit: int(o.limit, Math.min(R.findLimit, max), max), skip: int(o.skip, 0, 1e9), ...(sort ? { sort } : {}) };
}
function checkDoc(raw: unknown): Record<string, unknown> {
  if (!isObject(raw)) throw refuse("A document must be an object", "invalid");
  for (const k of Object.keys(raw)) if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(k)) throw refuse(`Field names have only letters, digits and _: ${JSON.stringify(k)}`, "invalid");
  if (JSON.stringify(raw).length > R.maxDocBytes) throw refuse(`A document can have at most ${R.maxDocBytes / 1024} KB`, "too_big");
  return raw;
}
function checkId(raw: unknown): string {
  if (typeof raw !== "string" || !raw || raw.length > 200) throw refuse("An id must be a text of at most 200 characters", "invalid");
  return raw;
}
function checkChange(raw: unknown) {
  const c = isObject(raw) ? raw : {};
  if (c.set === undefined && c.inc === undefined) throw refuse("updateWhere needs what to change: set, inc or both", "invalid");
  const inc = c.inc === undefined ? undefined : isObject(c.inc) && Object.values(c.inc).every((v) => typeof v === "number" && Number.isFinite(v)) ? (checkDoc(c.inc) as Record<string, number>) : (() => { throw refuse("inc must be like { count: 1 }", "invalid"); })();
  return { ...(c.set !== undefined ? { set: checkDoc(c.set) } : {}), ...(inc ? { inc } : {}) };
}
/** Database errors an addon can act on, in its words. */
export async function translated<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof DuplicateKeyError) throw refuse(e.message, "duplicate");
    if (e instanceof BatchError) throw refuse(e.message, "no_match");
    throw e;
  }
}

export function createStorage(db: Db) {
  const store = db.store;
  const table = (m: Stored, name: unknown) => {
    if (typeof name !== "string" || !Object.hasOwn(m.storage?.collections ?? {}, name)) throw refuse(`The manifest doesn't declare the collection ${JSON.stringify(name)} (storage.collections)`, "forbidden");
    return tableOf(m.id, name);
  };
  const record = (m: Stored, r: unknown) => {
    if (!RECORDS.includes(r as RecordType) || !m.storage?.fields?.[r as RecordType]) throw refuse(`The manifest doesn't declare fields for ${JSON.stringify(r)} (storage.fields)`, "forbidden");
    return { type: r as RecordType, fields: recordFields(m, r as RecordType).fields };
  };
  /** Values to write: cleaned, checked against the manifest; null or nothing removes one. */
  const patchOf = (m: Stored, fields: Field[], raw: unknown) => {
    if (!isObject(raw)) throw refuse("The values must be an object", "invalid");
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => {
      const f = fields.find((x) => x.key === k);
      if (!f) throw refuse(`The manifest doesn't declare the field "${k}"`, "invalid");
      const r = checkValue(f, v, k);
      if (r.issues.length) throw refuse(`${k} ${r.issues[0].message}`, "invalid");
      return [fieldOf(m.id, k), r.value];
    }));
  };
  const valuesOf = (m: Stored, fields: Field[], d: Record<string, unknown>) => Object.fromEntries(fields.map((f) => [f.key, d[fieldOf(m.id, f.key)]]).filter(([, v]) => v !== undefined && v !== null));

  const data = {
    insert: (m: Stored, c: unknown, doc: unknown) => { const d = checkDoc(doc); if (d.id !== undefined) checkId(d.id); return translated(() => store.collection(table(m, c)).insert(d as Doc)); },
    get: (m: Stored, c: unknown, id: unknown) => store.collection(table(m, c)).get(checkId(id)),
    find: (m: Stored, c: unknown, f: unknown, o: unknown) => store.collection(table(m, c)).find(checkFilter(f), checkFind(o, R.maxFindLimit)),
    count: (m: Stored, c: unknown, f: unknown) => store.collection(table(m, c)).count(checkFilter(f)),
    update: (m: Stored, c: unknown, id: unknown, patch: unknown) => translated(() => store.collection(table(m, c)).update(checkId(id), checkDoc(patch))),
    updateWhere: (m: Stored, c: unknown, id: unknown, where: unknown, change: unknown) => translated(() => store.collection(table(m, c)).updateWhere(checkId(id), checkFilter(where), checkChange(change))),
    delete: (m: Stored, c: unknown, id: unknown) => store.collection(table(m, c)).delete(checkId(id)),
    deleteWhere: (m: Stored, c: unknown, f: unknown) => { const w = checkFilter(f); if (!Object.keys(w).length) throw refuse("deleteWhere needs a filter", "invalid"); return store.collection(table(m, c)).deleteWhere(w); },
    /** Steps on the addon's tables and on its values on records, all or none. */
    batch: (m: Stored, raw: unknown) => {
      if (!Array.isArray(raw) || !raw.length || raw.length > R.maxBatch) throw refuse(`A batch is a list of 1 to ${R.maxBatch} steps`, "invalid");
      const ops = raw.map((s): BatchOp => {
        const o = isObject(s) ? s : {};
        if (o.op === "setFields") { const r = record(m, o.record); return { op: "update", collection: RECORD_TABLE[r.type], id: checkId(o.id), patch: patchOf(m, r.fields, o.values) }; }
        const collection = table(m, o.collection);
        if (o.op === "insert") { const doc = checkDoc(o.doc); if (doc.id !== undefined) checkId(doc.id); return { op: "insert", collection, doc }; }
        if (o.op === "update") return { op: "update", collection, id: checkId(o.id), patch: checkDoc(o.patch) };
        if (o.op === "updateWhere") return { op: "updateWhere", collection, id: checkId(o.id), where: checkFilter(o.where), change: checkChange(o) };
        if (o.op === "delete") return { op: "delete", collection, id: checkId(o.id) };
        throw refuse("Each step's op is insert, update, updateWhere, delete or setFields", "invalid");
      });
      // Records of the shop come back without anything that isn't the addon's.
      return translated(async () => (await store.batch(ops)).map((d, i) => (d && ops[i].collection.startsWith("addon_") ? d : null)));
    },
  };
  const fields = {
    get: async (m: Stored, r: unknown, id: unknown) => { const x = record(m, r), d = await store.collection(RECORD_TABLE[x.type]).get(checkId(id)); return d && valuesOf(m, x.fields, d); },
    /** Writes the values given and leaves the others. Null when the record doesn't exist. */
    set: async (m: Stored, r: unknown, id: unknown, values: unknown) => { const x = record(m, r), d = await translated(() => store.collection(RECORD_TABLE[x.type]).update(checkId(id), patchOf(m, x.fields, values))); return d && valuesOf(m, x.fields, d); },
    /** Records by the addon's own values. */
    find: async (m: Stored, r: unknown, f: unknown, o: unknown) => {
      const x = record(m, r), known = new Set(x.fields.map((y) => y.key));
      const filter = Object.fromEntries(Object.entries(checkFilter(f)).map(([k, v]) => { if (!known.has(k)) throw refuse(`The manifest doesn't declare the field "${k}"`, "invalid"); return [fieldOf(m.id, k), v]; }));
      if (!Object.keys(filter).length) throw refuse("fields.find needs a filter", "invalid");
      return (await store.collection(RECORD_TABLE[x.type]).find(filter, checkFind(o, R.maxFindLimit))).map((d) => ({ id: d.id, values: valuesOf(m, x.fields, d) }));
    },
  };

  /** Makes the tables and indexes the manifest declares. `drop` (from an older version): also removes what it no longer declares. */
  async function prepare(m: Stored) {
    for (const [name, c] of Object.entries(m.storage?.collections ?? {})) await store.setIndexes(tableOf(m.id, name), tag(m.id), c.indexes ?? []);
    for (const r of RECORDS) await store.setIndexes(RECORD_TABLE[r], tag(m.id), recordFields(m, r).indexed.map((k) => ({ fields: [fieldOf(m.id, k)] })));
  }
  async function erase(m: Stored) {
    for (const name of Object.keys(m.storage?.collections ?? {})) await store.drop(tableOf(m.id, name));
    for (const r of RECORDS) {
      const keys = recordFields(m, r).fields.map((f) => fieldOf(m.id, f.key)), col = store.collection(RECORD_TABLE[r]);
      for (const k of keys) for (;;) {
        const found = await col.find({ [k]: { $ne: null } }, { limit: 500 });
        for (const d of found) await col.update(d.id, Object.fromEntries(keys.map((x) => [x, undefined])));
        if (found.length < 500) break;
      }
      await store.setIndexes(RECORD_TABLE[r], tag(m.id), []);
    }
  }
  /** Everything the addon has declared in any version, so that erasing misses nothing. */
  const merge = (a: AddonManifest["storage"], b: AddonManifest["storage"]): AddonManifest["storage"] => (a || b ? {
    collections: { ...a?.collections, ...b?.collections },
    fields: Object.fromEntries(RECORDS.filter((r) => a?.fields?.[r] || b?.fields?.[r]).map((r) => [r, { ...a?.fields?.[r], ...b?.fields?.[r] }])),
  } : undefined);
  async function summary(m: Stored) {
    return {
      collections: await Promise.all(Object.keys(m.storage?.collections ?? {}).map(async (name) => ({ name, count: await store.collection(tableOf(m.id, name)).count() }))),
      fields: RECORDS.flatMap((record) => recordFields(m, record).fields.map((f) => ({ record, title: f.title }))),
    };
  }
  /** For the backoffice: a record without addons' raw fields, and those values with their names. */
  function present<T extends Doc>(record: RecordType, d: T, addons: AddonManifest[]) {
    const plain = Object.fromEntries(Object.entries(d).filter(([k]) => !isAddonField(k))) as T;
    const extra = addons.flatMap((m) => { const fs = recordFields(m, record).fields, v = valuesOf(m, fs, d); const items = fs.filter((f) => v[f.key] !== undefined).map((f) => ({ title: f.title, value: valueText(f, v[f.key]) })); return items.length ? [{ addon: m.id, name: m.name, items }] : []; });
    return { ...plain, ...(extra.length ? { addons: extra } : {}), ...valuesFor(record, d, addons) };
  }
  /** The values as they are, by addon and key: for columns and filters in a list. Nothing when there are none. */
  function valuesFor(record: RecordType, d: object, addons: AddonManifest[]): { addonValues?: Record<string, Record<string, unknown>> } {
    const out = addons.flatMap((m) => { const v = valuesOf(m, recordFields(m, record).fields, d as Record<string, unknown>); return Object.keys(v).length ? [[m.id, v] as const] : []; });
    return out.length ? { addonValues: Object.fromEntries(out) } : {};
  }
  return { data, fields, prepare, erase, merge, summary, present, valuesFor };
}
export type Storage = ReturnType<typeof createStorage>;
