import { readFileSync } from "node:fs";
import AjvModule, { type ErrorObject } from "ajv";
import semver from "semver";
import { isHost } from "./capabilities.ts";
import { checkValues, parseFields, type Field } from "./fields.ts";
import type { PermissionId } from "@openshop/iam";

export const MANIFEST_FILE = "openshop.addon.json";
/**
 * The version of the addon API: what a manifest's `openshop` range is checked against. It has its own number, so that
 * OpenShop can be released without breaking addons. Below 1.0.0 a minor version may still change what addons rely on.
 */
export const ADDON_API_VERSION = "0.2.4";

export const EVENTS = ["order.placed", "order.status_changed", "product.changed", "customer.created", "time.hourly", "time.daily"] as const;
export type EventType = (typeof EVENTS)[number];
/** The records of the shop addons can keep values on. */
export const RECORDS = ["order", "product", "customer"] as const;
export type RecordType = (typeof RECORDS)[number];

export const THEME_PAGES = ["home", "page", "product", "category", "search", "cart", "checkout", "order", "account", "setPassword", "message"] as const;
export type ThemePage = (typeof THEME_PAGES)[number];
/** Places in the shop where addons' blocks appear by themselves. Those in interactive parts can't have .astro blocks. */
export const SLOTS = ["page.top", "page.bottom", "product.after-buy", "product.bottom", "category.top", "category.bottom", "cart.items", "cart.summary", "checkout.summary", "order.details"] as const;
export type SlotName = (typeof SLOTS)[number];
export const LIVE_SLOTS: readonly SlotName[] = ["cart.items", "cart.summary", "checkout.summary", "order.details"];
/** Something the addon shows in the shop. Its full id is `addon/block`. */
export interface AddonBlock { id: string; title: string; description?: string; component: string; settings?: Record<string, unknown> }
export interface AddonSlot { slot: SlotName; block: string; settings?: Record<string, unknown> }
/** A page of the addon in the backoffice. */
export interface AddonScreen { id: string; title: string; file: string; permission?: "owner" | PermissionId; actions?: string[] }
export interface AddonPanel extends AddonScreen { on: RecordType }
/** For the records someone has selected. `action` gets { ids }; `opens` is one of the addon's screens. */
export interface AddonButton { id: string; title: string; on: RecordType; action?: string; opens?: string; permission?: "owner" | PermissionId }
/** Keys of the values the addon keeps on these records. */
export interface AddonListParts { columns?: string[]; filters?: string[] }
/** A step in the checkout. Its full id is `addon:step`. */
export interface AddonStep { id: string; title: string; after?: string; replaces?: CoreStep; component?: string }
/** The checkout's own steps that ask for something. */
export const CORE_STEPS = ["contact", "address"] as const;
export type CoreStep = (typeof CORE_STEPS)[number];
/** Something the addon adds to the total. `kind` is its tag for offers and reports; `options` are what can be chosen. */
export interface AddonCharge { kind: string; title: string; options?: ChargeOption[] }
export interface ChargeOption { id: string; title: string }
export interface AddonManifest {
  $schema?: string;
  manifestVersion: 1;
  id: string;
  type: "extension" | "theme" | "database";
  name: string;
  description?: string;
  version: string;
  developer: { name: string; url?: string; email?: string };
  homepage?: string;
  license?: string;
  openshop: string;
  capabilities?: {
    network?: string[];
    data?: ("products.read" | "products.write" | "carts.read" | "orders.read" | "orders.write" | "customers.read" | "customers.write")[];
    checkout?: ("steps" | "charges" | "replaceSteps")[];
    storefront?: ("blocks" | "actions")[];
    backoffice?: ("screens" | "lists")[];
    secrets?: "read"[];
  };
  main?: string;
  settings?: string;
  events?: EventType[];
  storage?: {
    collections?: Record<string, { indexes?: { fields: string[]; unique?: boolean }[] }>;
    fields?: Partial<Record<RecordType, Record<string, Record<string, unknown>>>>;
  };
  backoffice?: { folder?: string; screens?: AddonScreen[]; panels?: AddonPanel[]; cards?: AddonScreen[]; buttons?: AddonButton[]; lists?: Partial<Record<RecordType, AddonListParts>> };
  checkout?: { steps?: AddonStep[]; charges?: AddonCharge[] };
  storefront?: { blocks?: AddonBlock[]; slots?: AddonSlot[]; actions?: string[] };
  theme?: { layout?: string; styles?: string[]; pages?: Partial<Record<ThemePage, string>>; look?: Record<string, unknown> };
}

/** Something the addon's developer has to fix. `path` is where: a manifest field ("capabilities.data.0") or a file. */
export interface Issue { path: string; message: string }

const Ajv = (AjvModule as unknown as { default?: typeof AjvModule }).default ?? AjvModule;
const schema = JSON.parse(readFileSync(new URL("../openshop.addon.schema.json", import.meta.url), "utf8"));
const validate = new (Ajv as unknown as new (o: object) => { compile(s: object): ((d: unknown) => boolean) & { errors?: ErrorObject[] | null } })({ allErrors: true, strict: true, allowUnionTypes: true, strictTypes: false }).compile(schema);

const HINTS: Record<string, string> = {
  id: 'must be vendor.name in lower-case letters and digits, for example "acme.parcel"',
  main: "must be a .js or .mjs file (TypeScript has to be compiled first)",
  settings: "must be a .json file",
  "developer.url": "must be an https:// address", homepage: "must be an https:// address", "developer.email": "must be an email address",
  name: "must not be empty", "developer.name": "must not be empty",
};
function issueOf(e: ErrorObject): Issue {
  const path = e.instancePath.slice(1).replace(/\//g, ".");
  const at = (k: string) => (path ? `${path}.${k}` : k);
  const p = e.params as Record<string, unknown>;
  if (e.keyword === "required") return { path: at(String(p.missingProperty)), message: "is missing" };
  if (e.keyword === "additionalProperties") return { path: at(String(p.additionalProperty)), message: "isn't a known field" };
  if (e.keyword === "enum") return { path, message: `must be one of: ${(p.allowedValues as unknown[]).join(", ")}` };
  if (e.keyword === "const") return { path, message: `must be ${JSON.stringify(p.allowedValue)}` };
  if (e.keyword === "pattern") return { path, message: HINTS[path] ?? (path.startsWith("theme.styles") ? "must be a .css file" : path.startsWith("backoffice") && path.endsWith(".file") ? "must be an .html file" : path.endsWith(".component") ? (path.startsWith("storefront") ? "must be a .svelte, .astro or .js file in a folder of the addon, for example shop/Countdown.svelte" : "must be a .svelte file in a folder of the addon, for example shop/Delivery.svelte") : path.startsWith("theme") ? "must be an .astro file" : "isn't in the right format") };
  return { path, message: e.message ?? "isn't valid" };
}

/** A file of the addon: relative, with forward slashes, and never outside the addon or in its dependencies. */
export const isAddonFile = (p: string) => /^(?![/.])[^\\\0:]+$/.test(p) && p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && s !== "node_modules");

/** The values an addon keeps on one kind of record, and which of them are indexed. */
export function recordFields(m: Pick<AddonManifest, "storage">, record: RecordType): { fields: Field[]; indexed: string[]; editable: string[]; issues: Issue[] } {
  const props = m.storage?.fields?.[record];
  if (!props) return { fields: [], indexed: [], editable: [], issues: [] };
  const at = `storage.fields.${record}`;
  const marked = (mark: "index" | "editable") => Object.entries(props).filter(([, v]) => v?.[mark] === true).map(([k]) => k);
  const r = parseFields({ type: "object", properties: Object.fromEntries(Object.entries(props).map(([k, v]) => { const { index: _i, editable: _e, ...rest } = v ?? {}; return [k, rest]; })) }, at);
  for (const [k, v] of Object.entries(props)) {
    for (const mark of ["index", "editable"] as const) if (v?.[mark] !== undefined && typeof v[mark] !== "boolean") r.issues.push({ path: `${at}.${k}.${mark}`, message: "must be true or false" });
    if (v?.editable === true && record !== "product") r.issues.push({ path: `${at}.${k}.editable`, message: "is only possible on products so far" });
  }
  return { ...r, indexed: marked("index"), editable: marked("editable") };
}

/** Every backoffice page, in the order of the manifest. */
export const addonViews = (m: Pick<AddonManifest, "backoffice">): (AddonScreen & { kind: "screen" | "panel" | "card"; on: RecordType | null })[] => [
  ...(m.backoffice?.screens ?? []).map((s) => ({ ...s, kind: "screen" as const, on: null })), ...(m.backoffice?.panels ?? []).map((p) => ({ ...p, kind: "panel" as const })),
  ...(m.backoffice?.cards ?? []).map((c) => ({ ...c, kind: "card" as const, on: null })),
];
/** The columns and filters an addon adds to a list, as fields. */
export function listParts(m: Pick<AddonManifest, "storage" | "backoffice">, on: RecordType): { columns: Field[]; filters: Field[] } {
  const p = m.backoffice?.lists?.[on], fields = p ? recordFields(m, on).fields : [], pick = (keys?: string[]) => (keys ?? []).flatMap((k) => fields.find((f) => f.key === k) ?? []);
  return { columns: pick(p?.columns), filters: pick(p?.filters) };
}
/** Everything an addon puts into screens that aren't its own. The owner can turn each of them off by its key. */
export function placesOf(m: Pick<AddonManifest, "storage" | "backoffice">): { key: string; title: string; where: string }[] {
  const b = m.backoffice;
  return [
    ...RECORDS.flatMap((r) => { const p = listParts(m, r); return [...p.columns.map((f) => ({ key: `column/${r}/${f.key}`, title: f.title, where: `A column in the list of ${r}s` })), ...p.filters.map((f) => ({ key: `filter/${r}/${f.key}`, title: f.title, where: `A filter in the list of ${r}s` }))]; }),
    ...(b?.buttons ?? []).map((x) => ({ key: `button/${x.id}`, title: x.title, where: `A button for ${x.on}s` })),
    ...(b?.panels ?? []).map((x) => ({ key: `panel/${x.id}`, title: x.title, where: `On the page of ${x.on === "order" ? "an" : "a"} ${x.on}` })),
    ...(b?.cards ?? []).map((x) => ({ key: `card/${x.id}`, title: x.title, where: "On the start page" })),
  ];
}

/** What the owner fills in for each place a block is in. */
export const blockFields = (b: Pick<AddonBlock, "settings">, at = "settings") => (b.settings ? parseFields({ type: "object", ...b.settings }, at) : { fields: [], issues: [] });

/** Every file the manifest names, with where it names it. */
export function manifestFiles(m: AddonManifest): Issue[] {
  const out: Issue[] = [];
  const add = (path: string, file?: string) => { if (file !== undefined) out.push({ path, message: file }); };
  add("main", m.main);
  add("settings", m.settings);
  m.backoffice?.screens?.forEach((v, i) => add(`backoffice.screens.${i}.file`, v.file));
  m.backoffice?.panels?.forEach((v, i) => add(`backoffice.panels.${i}.file`, v.file));
  m.backoffice?.cards?.forEach((v, i) => add(`backoffice.cards.${i}.file`, v.file));
  m.checkout?.steps?.forEach((s, i) => add(`checkout.steps.${i}.component`, s.component));
  if (m.theme) {
    if (m.theme.layout) add("theme.layout", m.theme.layout);
    m.theme.styles?.forEach((f, i) => add(`theme.styles.${i}`, f));
    for (const [k, f] of Object.entries(m.theme.pages ?? {})) add(`theme.pages.${k}`, f);
  }
  m.storefront?.blocks?.forEach((b, i) => add(`storefront.blocks.${i}.component`, b.component));
  return out;
}

export const isCompatible = (m: Pick<AddonManifest, "openshop">, apiVersion = ADDON_API_VERSION) => semver.satisfies(apiVersion, m.openshop);

/** Reads a manifest. Either a manifest that is safe to use, or everything that is wrong with it (never both). */
export function parseManifest(text: string): { manifest: AddonManifest; issues: [] } | { manifest: null; issues: Issue[] } {
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { return { manifest: null, issues: [{ path: MANIFEST_FILE, message: `isn't valid JSON: ${(e as Error).message}` }] }; }
  if (!validate(raw)) {
    const seen = new Set<string>();
    const issues = (validate.errors ?? []).filter((e) => e.keyword !== "propertyNames").map(issueOf).filter((i) => { const k = `${i.path} ${i.message}`; return !seen.has(k) && seen.add(k); });
    return { manifest: null, issues: issues.length ? issues : [{ path: MANIFEST_FILE, message: "isn't valid" }] };
  }
  const m = raw as AddonManifest;
  const issues: Issue[] = [];
  if (semver.valid(m.version) !== m.version) issues.push({ path: "version", message: 'must be a semantic version, for example "1.2.0"' });
  if (semver.validRange(m.openshop) === null) issues.push({ path: "openshop", message: 'must be a version range, for example "^0.1.0"' });
  else if (!isCompatible(m)) issues.push({ path: "openshop", message: `this addon needs addon API ${m.openshop}; this OpenShop has ${ADDON_API_VERSION}` });
  m.capabilities?.network?.forEach((h, i) => { if (!isHost(h)) issues.push({ path: `capabilities.network.${i}`, message: `"${h}" isn't a host name. Leave out https:// and any path, for example "api.acme.dev"` }); });
  if (m.type === "database") {
    if (!m.main) issues.push({ path: "main", message: "is missing (databases need the module that opens them)" });
    for (const k of ["theme", "events", "storage", "backoffice", "checkout", "storefront", "capabilities"] as const) if (m[k]) issues.push({ path: k, message: "isn't for databases: they only have main and settings" });
  }
  if (m.type === "extension" && !m.main) issues.push({ path: "main", message: "is missing (extensions need the module that runs on the server)" });
  if (m.type === "theme" && !m.theme) issues.push({ path: "theme", message: "is missing (themes need to say which file draws which page)" });
  if (m.type === "extension" && m.theme) issues.push({ path: "theme", message: 'is only for addons of type "theme"' });
  if (m.type === "theme") {
    for (const k of ["main", "events", "storage", "backoffice", "checkout"] as const) if (m[k]) issues.push({ path: k, message: "is only for extensions" });
    for (const k of Object.keys(m.capabilities ?? {})) if (k !== "storefront") issues.push({ path: `capabilities.${k}`, message: "is only for extensions: a theme has no code on the server" });
    if (m.storefront?.actions || m.capabilities?.storefront?.includes("actions")) issues.push({ path: "storefront.actions", message: "is only for extensions: a theme has no code on the server" });
    if (m.theme && !m.theme.layout && !m.theme.styles?.length && !Object.keys(m.theme.pages ?? {}).length) issues.push({ path: "theme", message: "says nothing: it needs a layout, styles or pages" });
  }
  for (const r of RECORDS) issues.push(...recordFields(m, r).issues);
  if (m.backoffice) {
    const { folder, buttons = [], lists = {}, ...pages } = m.backoffice, views = addonViews(m), caps = m.capabilities?.backoffice;
    if (views.length && !caps?.includes("screens")) issues.push({ path: "capabilities.backoffice", message: 'must include "screens", so the owner sees that the addon has pages in the backoffice' });
    if ((buttons.length || Object.keys(lists).length) && !caps?.includes("lists")) issues.push({ path: "capabilities.backoffice", message: 'must include "lists", so the owner sees that the addon adds something to the lists of orders, products and customers' });
    if (!views.length && !buttons.length && !Object.keys(lists).length) issues.push({ path: "backoffice", message: "adds nothing: it needs screens, panels, cards, buttons or lists" });
    if (views.length && folder === undefined) issues.push({ path: "backoffice.folder", message: "is missing: it says where the addon's pages and everything they load are" });
    else if (folder !== undefined && !isAddonFile(folder)) issues.push({ path: "backoffice.folder", message: `"${folder}" must be a folder inside the addon, for example "ui"` });
    const seen = new Set<string>(), once = (id: string, path: string) => { if (seen.has(id)) issues.push({ path: `${path}.id`, message: `"${id}" is used twice` }); seen.add(id); };
    for (const kind of ["screens", "panels", "cards"] as const) pages[kind]?.forEach((v, i) => {
      once(v.id, `backoffice.${kind}.${i}`);
      if (folder !== undefined && !v.file.startsWith(`${folder}/`)) issues.push({ path: `backoffice.${kind}.${i}.file`, message: `must be in the folder "${folder}"` });
    });
    buttons.forEach((b, i) => {
      once(b.id, `backoffice.buttons.${i}`);
      if (!b.action && !b.opens) issues.push({ path: `backoffice.buttons.${i}`, message: "does nothing: it needs an action, a screen it opens, or both" });
      if (b.opens && !pages.screens?.some((s) => s.id === b.opens)) issues.push({ path: `backoffice.buttons.${i}.opens`, message: `there is no screen "${b.opens}"` });
    });
    for (const [on, p] of Object.entries(lists)) for (const kind of ["columns", "filters"] as const) p[kind]?.forEach((key, i) => {
      const f = recordFields(m, on as RecordType).fields.find((x) => x.key === key), path = `backoffice.lists.${on}.${kind}.${i}`;
      if (!f) issues.push({ path, message: `the addon keeps no value called "${key}" on ${on}s (storage.fields.${on})` });
      else if (kind === "filters" && f.type !== "choice" && f.type !== "boolean") issues.push({ path, message: `"${key}" can't be a filter: only choices ("enum" or "oneOf") and yes/no can` });
    });
  }
  if (m.checkout) {
    const { steps = [], charges = [] } = m.checkout, caps = m.capabilities;
    const needs = (yes: boolean, has: boolean | undefined, path: string, what: string) => { if (yes && !has) issues.push({ path, message: what }); };
    needs(steps.length > 0, caps?.checkout?.includes("steps"), "capabilities.checkout", 'must include "steps", so the owner sees that the addon adds steps to the checkout');
    needs(charges.length > 0, caps?.checkout?.includes("charges"), "capabilities.checkout", 'must include "charges", so the owner sees that the addon adds amounts to orders');
    needs(steps.some((s) => s.replaces), caps?.checkout?.includes("replaceSteps"), "capabilities.checkout", 'must include "replaceSteps", because a step has "replaces"');
    needs(steps.some((s) => s.component), caps?.storefront?.includes("blocks"), "capabilities.storefront", 'must include "blocks", because a step has a "component" that runs in customers\' browsers');
    steps.forEach((s, i) => {
      if (steps.findIndex((x) => x.id === s.id) !== i) issues.push({ path: `checkout.steps.${i}.id`, message: `"${s.id}" is used twice` });
      if (s.replaces && s.after) issues.push({ path: `checkout.steps.${i}.after`, message: 'can\'t be combined with "replaces": the step comes where the other one was' });
    });
    charges.forEach((c, i) => { if (charges.findIndex((x) => x.kind === c.kind) !== i) issues.push({ path: `checkout.charges.${i}.kind`, message: `"${c.kind}" is used twice` }); c.options?.forEach((o, k) => { if (c.options!.findIndex((x) => x.id === o.id) !== k) issues.push({ path: `checkout.charges.${i}.options.${k}.id`, message: `"${o.id}" is used twice` }); }); });
  } else for (const k of ["steps", "charges", "replaceSteps"] as const) if (m.capabilities?.checkout?.includes(k)) { issues.push({ path: "checkout", message: "is missing: it says which steps and charges the addon has" }); break; }
  if (m.storefront) {
    const { blocks = [], slots = [], actions = [] } = m.storefront, caps = m.capabilities?.storefront;
    if (blocks.length && !caps?.includes("blocks")) issues.push({ path: "capabilities.storefront", message: 'must include "blocks", so the owner sees that the addon shows something of its own in the shop' });
    if (actions.length && !caps?.includes("actions")) issues.push({ path: "capabilities.storefront", message: 'must include "actions", so the owner sees that visitors\' browsers can ask the addon something' });
    if (actions.length && !blocks.length && !m.checkout?.steps?.some((s) => s.component)) issues.push({ path: "storefront.actions", message: "is for the addon's own blocks and checkout components, and it has none" });
    blocks.forEach((b, i) => {
      if (blocks.findIndex((x) => x.id === b.id) !== i) issues.push({ path: `storefront.blocks.${i}.id`, message: `"${b.id}" is used twice` });
      issues.push(...blockFields(b, `storefront.blocks.${i}.settings`).issues);
    });
    slots.forEach((s, i) => {
      const b = blocks.find((x) => x.id === s.block);
      if (!b) issues.push({ path: `storefront.slots.${i}.block`, message: `there is no block "${s.block}"` });
      else if (LIVE_SLOTS.includes(s.slot) && b.component.endsWith(".astro")) issues.push({ path: `storefront.slots.${i}.block`, message: `${s.slot} is in an interactive part of the shop: the block's component must be a .svelte or .js file` });
      else if (b && !blockFields(b).issues.length) for (const x of checkValues(blockFields(b).fields, s.settings ?? {}, { partial: true }).issues) issues.push({ path: `storefront.slots.${i}.settings.${x.field}`, message: x.message });
    });
  }
  if (m.capabilities?.storefront?.includes("actions") && !m.storefront?.actions?.length) issues.push({ path: "storefront.actions", message: "is missing: it says what visitors' browsers may ask for" });
  for (const f of manifestFiles(m)) if (!isAddonFile(f.message)) issues.push({ path: f.path, message: `"${f.message}" must be a path inside the addon, for example "dist/index.js"` });
  return issues.length ? { manifest: null, issues } : { manifest: m, issues: [] };
}
