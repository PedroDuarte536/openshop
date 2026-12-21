// The values addons keep on products, as far as staff and product files are concerned: which there are, reading them,
// and checking new ones. An addon declares them (storage.fields.product) and marks the ones staff may edit.
import { checkValue, recordFields, type Field } from "@openshop/addons";
import type { Addon } from "../addons/types.ts";
import { fieldOf, isAddonField } from "../addons/storage.ts";
import type { FieldError } from "./model.ts";
import { parseBool } from "./model.ts";

/** Addon id -> key -> value. */
export type AddonValues = Record<string, Record<string, unknown>>;
export interface AddonProductFields { addon: string; name: string; fields: (Field & { editable: boolean })[] }

export const productAddonFields = (addons: Addon[]): AddonProductFields[] => addons.flatMap((a) => {
  const r = recordFields(a.manifest, "product");
  return r.fields.length ? [{ addon: a.id, name: a.manifest.name, fields: r.fields.map((f) => ({ ...f, editable: r.editable.includes(f.key) })) }] : [];
});

/** `all`: also values staff can't edit (a backup being restored). Null or empty removes a value. */
export function addonValuePatch(defs: AddonProductFields[], raw: unknown, all = false): { set: Record<string, unknown>; errors: FieldError[] } {
  const set: Record<string, unknown> = {}, errors: FieldError[] = [];
  for (const [addon, values] of Object.entries((raw ?? {}) as AddonValues)) {
    const def = defs.find((d) => d.addon === addon);
    for (const [key, v] of Object.entries(values ?? {})) {
      const f = def?.fields.find((x) => x.key === key), field = `addonValues.${addon}.${key}`;
      if (!f) { errors.push({ field, message: def ? "isn't a known field" : "this addon isn't installed" }); continue; }
      if (!f.editable && !all) { errors.push({ field, message: "is kept by the addon and can't be changed here" }); continue; }
      const r = checkValue(f, v, key);
      if (r.issues.length) errors.push({ field, message: r.issues[0].message }); else set[fieldOf(addon, key)] = r.value ?? null;
    }
  }
  return { set, errors };
}

export function addonValuesOf(defs: AddonProductFields[], p: Record<string, unknown>): AddonValues {
  const out: AddonValues = {};
  for (const d of defs) for (const f of d.fields) { const v = p[fieldOf(d.addon, f.key)]; if (v !== undefined && v !== null) (out[d.addon] ??= {})[f.key] = v; }
  return out;
}
export const withoutAddonFields = <T extends object>(p: T): T => Object.fromEntries(Object.entries(p).filter(([k]) => !isAddonField(k))) as T;

// ------------------------------------------------------------------ product files: one column per value
export const addonColumn = (addon: string, key: string) => `addon:${addon}.${key}`;
export const addonTargets = (defs: AddonProductFields[]) => defs.flatMap((d) => d.fields.map((f) => ({ value: addonColumn(d.addon, f.key), label: `${d.name}: ${f.title}`, addon: d.addon, field: f })));
export function addonCell(f: Field, v: unknown, decimal: "." | ","): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return decimal === "," ? String(v).replace(".", ",") : String(v);
  const label = (x: unknown) => (f.type === "choice" || f.type === "choices" ? f.options?.find((o) => o.value === x)?.label ?? String(x) : String(x));
  return Array.isArray(v) ? v.map(label).join("|") : label(v);
}
/** A cell as a value the field can check. What can't be read stays text, so the check says what was expected. */
export function readAddonCell(f: Field, text: string, decimal: "." | ","): unknown {
  const v = text.trim();
  if (!v) return null;
  if (f.type === "number" || f.type === "integer") { const n = (decimal === "," ? /^-?\d+(,\d+)?$/ : /^-?\d+(\.\d+)?$/).test(v) ? Number(v.replace(",", ".")) : NaN; return Number.isFinite(n) ? n : v; }
  if (f.type === "boolean") return parseBool(v) ?? v;
  const option = (x: string) => { const low = x.toLowerCase(); return f.type === "choice" || f.type === "choices" ? f.options?.find((o) => o.value.toLowerCase() === low || o.label.toLowerCase() === low)?.value ?? x : x; };
  return f.type === "choices" ? v.split("|").map((x) => x.trim()).filter(Boolean).map(option) : option(v);
}
