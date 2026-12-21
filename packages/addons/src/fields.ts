// The fields addons declare: the settings the owner fills in, and the values an addon keeps on orders and products.
// They are written as JSON Schema, but only a small part of it that OpenShop can always draw as a form and check by
// itself. Anything else is refused when the addon is installed, not when the owner opens the form.
import type { Issue } from "./manifest.ts";

/** `help` and `cents` (what choosing it costs) are shown in the checkout. `charge`: the tag of that cost, so that offers on it show. */
export interface Option { value: string; label: string; help?: string; cents?: number; charge?: string }
export interface SimpleField {
  key: string; title: string; help: string | null; required: boolean;
  type: "text" | "multiline" | "email" | "url" | "secret" | "number" | "integer" | "boolean" | "choice" | "choices";
  options?: Option[];
  min?: number; max?: number; minLength?: number; maxLength?: number;
  default?: unknown;
}
/** A table: rows with the same columns, such as a price per country. */
export interface TableField { key: string; title: string; help: string | null; required: boolean; type: "table"; columns: SimpleField[]; minItems?: number; maxItems: number; default?: unknown }
export type Field = SimpleField | TableField;
export type Values = Record<string, unknown>;
export interface FieldIssue { field: string; message: string }

const KEY = /^[a-z][a-zA-Z0-9]{0,39}$/;
const TAG = /^[a-z][a-z0-9-]{0,29}(\.[a-z0-9][a-z0-9-]{0,39})?$/;
const MAX_TEXT = 2000, MAX_SECRET = 8000, MAX_ROWS = 500, MAX_FIELDS = 60;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ANNOTATIONS = ["$schema", "$id", "$comment", "title", "description"];
const COMMON = ["type", "title", "description", "default", "$comment"];

/** Reads an object schema into fields, or says what isn't supported and where. */
export function parseFields(schema: unknown, at: string, opts: { secrets?: boolean; tables?: boolean } = {}): { fields: Field[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const bad = (path: string, message: string) => { issues.push({ path, message }); };
  if (!isObject(schema) || schema.type !== "object" || !isObject(schema.properties)) return { fields: [], issues: [{ path: at, message: 'must be a JSON Schema with "type": "object" and "properties"' }] };
  for (const k of Object.keys(schema)) if (![...ANNOTATIONS, "type", "properties", "required", "additionalProperties"].includes(k)) bad(`${at}.${k}`, "isn't supported here");
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const r of required) if (!(String(r) in schema.properties)) bad(`${at}.required`, `names "${r}", which isn't one of the properties`);
  const entries = Object.entries(schema.properties);
  if (entries.length > MAX_FIELDS) bad(at, `has too many fields (at most ${MAX_FIELDS})`);

  const one = (key: string, raw: unknown, path: string, nested: boolean, req: boolean): Field | null => {
    if (!KEY.test(key)) { bad(path, "names start with a lower-case letter and have only letters and digits"); return null; }
    if (!isObject(raw)) { bad(path, "must be an object"); return null; }
    const base = { key, title: typeof raw.title === "string" && raw.title.trim() ? raw.title.slice(0, 120) : key, help: typeof raw.description === "string" ? raw.description.slice(0, 500) : null, required: req, ...(raw.default !== undefined ? { default: raw.default } : {}) };
    const only = (...keys: string[]) => { for (const k of Object.keys(raw)) if (!COMMON.includes(k) && !keys.includes(k)) bad(`${path}.${k}`, "isn't supported for this field"); };
    const num = (k: string) => { const v = raw[k]; if (v === undefined) return undefined; if (typeof v !== "number" || !Number.isFinite(v)) { bad(`${path}.${k}`, "must be a number"); return undefined; } return v; };
    /** Choices with a text each, as JSON Schema writes them: [{ const, title, description }]. `cents` and `charge` are ours. */
    const described = (list: unknown, p: string): Option[] => {
      const ok = Array.isArray(list) && list.length > 0 && list.length <= 300 && list.every((o) => isObject(o) && typeof o.const === "string" && o.const.length <= 200 && Object.keys(o).every((k) => ["const", "title", "description", "cents", "charge"].includes(k)) && (o.charge === undefined || (typeof o.charge === "string" && TAG.test(o.charge))) && (o.cents === undefined || (Number.isSafeInteger(o.cents) && Number(o.cents) >= 0)));
      if (!ok || new Set((list as { const: string }[]).map((o) => o.const)).size !== (list as unknown[]).length) { bad(p, 'must be a list of different choices like { "const": "express", "title": "Express" }, with "description", "cents" (a whole number) and "charge" ("delivery.express") if you like'); return []; }
      return (list as { const: string; title?: unknown; description?: unknown; cents?: number; charge?: string }[]).map((o) => ({ value: o.const, label: typeof o.title === "string" ? o.title.slice(0, 200) : o.const, ...(typeof o.description === "string" ? { help: o.description.slice(0, 500) } : {}), ...(o.cents !== undefined ? { cents: o.cents } : {}), ...(o.charge !== undefined ? { charge: o.charge } : {}) }));
    };
    const options = (list: unknown, names: unknown, p: string): Option[] => {
      if (!Array.isArray(list) || !list.length || list.length > 300 || !list.every((v) => typeof v === "string" && v.length <= 200) || new Set(list).size !== list.length) { bad(p, "must be a list of different texts"); return []; }
      return (list as string[]).map((value, i) => ({ value, label: Array.isArray(names) && typeof names[i] === "string" ? names[i].slice(0, 200) : value }));
    };
    let f: Field | null = null;
    if (raw.type === "string") {
      const range = { minLength: num("minLength"), maxLength: num("maxLength") };
      if (raw.enum !== undefined) { only("enum", "enumNames"); f = { ...base, type: "choice", options: options(raw.enum, raw.enumNames, `${path}.enum`) }; }
      else if (raw.oneOf !== undefined) { only("oneOf"); f = { ...base, type: "choice", options: described(raw.oneOf, `${path}.oneOf`) }; }
      else if (raw.writeOnly === true) {
        only("writeOnly", "minLength", "maxLength");
        if (!opts.secrets || nested) bad(`${path}.writeOnly`, "secrets are only possible as direct settings");
        if (raw.default !== undefined) bad(`${path}.default`, "secrets can't have a default");
        f = { ...base, type: "secret", ...range };
      } else {
        only("format", "minLength", "maxLength");
        const types: Record<string, SimpleField["type"]> = { email: "email", uri: "url", textarea: "multiline" };
        if (raw.format !== undefined && !(String(raw.format) in types)) bad(`${path}.format`, "must be one of: email, uri, textarea");
        f = { ...base, type: types[String(raw.format)] ?? "text", ...range };
      }
    } else if (raw.type === "number" || raw.type === "integer") { only("minimum", "maximum"); f = { ...base, type: raw.type, min: num("minimum"), max: num("maximum") }; }
    else if (raw.type === "boolean") { only(); f = { ...base, type: "boolean" }; }
    else if (raw.type === "array" && isObject(raw.items) && raw.items.type === "string" && raw.items.enum !== undefined) { only("items", "uniqueItems"); f = { ...base, type: "choices", options: options(raw.items.enum, raw.items.enumNames, `${path}.items.enum`) }; }
    else if (raw.type === "array" && isObject(raw.items) && raw.items.type === "string" && raw.items.oneOf !== undefined) { only("items", "uniqueItems"); f = { ...base, type: "choices", options: described(raw.items.oneOf, `${path}.items.oneOf`) }; }
    else if (raw.type === "array" && isObject(raw.items) && raw.items.type === "object" && opts.tables && !nested) {
      only("items", "minItems", "maxItems");
      const cols = isObject(raw.items.properties) ? raw.items.properties : {}, need = Array.isArray(raw.items.required) ? raw.items.required : [];
      const columns = Object.entries(cols).map(([k, v]) => one(k, v, `${path}.items.${k}`, true, need.includes(k))).filter((x): x is SimpleField => !!x && x.type !== "table");
      if (!columns.length || columns.length > 8) bad(`${path}.items`, "a table needs 1 to 8 columns (properties)");
      f = { ...base, type: "table", columns, minItems: num("minItems"), maxItems: Math.min(num("maxItems") ?? MAX_ROWS, MAX_ROWS) };
    } else bad(`${path}.type`, nested || !opts.tables ? "must be string, number, integer, boolean, or a list of choices" : "must be string, number, integer, boolean, a list of choices, or a list of objects (a table)");
    if (!f) return null;
    for (const k of Object.keys(f) as (keyof typeof f)[]) if (f[k] === undefined) delete f[k];
    if (f.default !== undefined && f.type !== "secret") { const e = checkValue(f, f.default, key); if (e.issues.length) bad(`${path}.default`, e.issues[0].message); }
    return f;
  };
  const fields = entries.map(([k, v]) => one(k, v, `${at}.${k}`, false, required.includes(k))).filter((f): f is Field => !!f);
  return { fields, issues };
}

/** One value, cleaned (texts trimmed, whole numbers whole), and what is wrong with it in words. Empty is `undefined`. */
export function checkValue(f: Field, raw: unknown, path: string): { value: unknown; issues: FieldIssue[] } {
  const no = (message: string) => ({ value: undefined, issues: [{ field: path, message }] });
  if (raw === undefined || raw === null || raw === "") return { value: undefined, issues: [] };
  switch (f.type) {
    case "boolean": return typeof raw === "boolean" ? { value: raw, issues: [] } : no("must be yes or no");
    case "number": case "integer":
      if (typeof raw !== "number" || !Number.isFinite(raw) || (f.type === "integer" && !Number.isSafeInteger(raw))) return no(f.type === "integer" ? "must be a whole number" : "must be a number");
      if (f.min !== undefined && raw < f.min) return no(`must be at least ${f.min}`);
      if (f.max !== undefined && raw > f.max) return no(`must be at most ${f.max}`);
      return { value: raw, issues: [] };
    case "choice": return f.options!.some((o) => o.value === raw) ? { value: raw, issues: [] } : no("must be one of the choices");
    case "choices":
      if (!Array.isArray(raw) || !raw.every((v) => f.options!.some((o) => o.value === v))) return no("must only contain the choices");
      return { value: f.options!.filter((o) => raw.includes(o.value)).map((o) => o.value), issues: [] };
    case "table": {
      if (!Array.isArray(raw) || !raw.every(isObject)) return no("must be a list of rows");
      if (raw.length > f.maxItems) return no(`can have at most ${f.maxItems} rows`);
      if (f.minItems !== undefined && raw.length < f.minItems) return no(`needs at least ${f.minItems} ${f.minItems === 1 ? "row" : "rows"}`);
      const rows = raw.map((r, i) => checkValues(f.columns, r, { prefix: `${path}.${i}.` }));
      return { value: rows.map((r) => r.values), issues: rows.flatMap((r) => r.issues) };
    }
    default: {
      if (typeof raw !== "string") return no("must be text");
      // A key is used exactly as it was given; only the line break a copy often brings along goes.
      const v = f.type === "secret" ? raw.replace(/^\s+|\s+$/g, "") : raw.trim();
      if (!v) return { value: undefined, issues: [] };
      const max = Math.min(f.maxLength ?? Infinity, f.type === "secret" ? MAX_SECRET : MAX_TEXT);
      if (v.length > max) return no(`must have at most ${max} characters`);
      if (f.minLength !== undefined && v.length < f.minLength) return no(`must have at least ${f.minLength} characters`);
      if (f.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return no("must be an email address");
      if (f.type === "url" && !(URL.canParse(v) && /^https?:$/.test(new URL(v).protocol))) return no("must be an address starting with https:// or http://");
      if (f.type !== "multiline" && /[\r\n]/.test(v)) return no("must be a single line");
      return { value: v, issues: [] };
    }
  }
}

/** Checks a whole set of values. Unknown names are refused. `partial`: what is required may still be missing. */
export function checkValues(fields: Field[], raw: unknown, opts: { prefix?: string; partial?: boolean } = {}): { values: Values; issues: FieldIssue[] } {
  const p = opts.prefix ?? "", issues: FieldIssue[] = [], values: Values = {};
  if (!isObject(raw)) return { values, issues: [{ field: p.replace(/\.$/, ""), message: "must be an object" }] };
  for (const k of Object.keys(raw)) if (!fields.some((f) => f.key === k)) issues.push({ field: `${p}${k}`, message: "isn't a known field" });
  for (const f of fields) {
    const r = checkValue(f, Object.hasOwn(raw, f.key) ? raw[f.key] : undefined, `${p}${f.key}`);
    issues.push(...r.issues);
    if (r.value !== undefined) values[f.key] = r.value;
    else if (f.required && !r.issues.length && !opts.partial) issues.push({ field: `${p}${f.key}`, message: "is required" });
  }
  return { values, issues };
}

/** The values an addon sees: what the owner chose, and the defaults for the rest. */
export const withDefaults = (fields: Field[], values: Values): Values => ({ ...Object.fromEntries(fields.filter((f) => f.type !== "secret" && f.default !== undefined).map((f) => [f.key, f.default])), ...values });
/** Required settings that have no value yet. The addon waits for them. `secrets`: the secrets that can be used. */
export const missingSettings = (fields: Field[], values: Values, secrets: ReadonlySet<string>): string[] => fields.filter((f) => f.required && (f.type === "secret" ? !secrets.has(f.key) : withDefaults(fields, values)[f.key] === undefined)).map((f) => f.key);

/** A value in words, for people. Nothing for an empty one. */
export function valueText(f: Field, v: unknown): string {
  if (v === undefined || v === null || v === "" || f.type === "secret") return "";
  const label = (x: unknown) => (f.type !== "table" && f.options?.find((o) => o.value === x)?.label) || String(x);
  if (f.type === "boolean") return v ? "Yes" : "No";
  if (f.type === "table") return "";
  return Array.isArray(v) ? v.map(label).join(", ") : label(v);
}
