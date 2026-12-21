// What addons bring to the shop's pages: the theme in use, blocks, and the places where blocks appear by themselves.
import { blockFields, checkValues, withDefaults, type AddonBlock, type Field, type SlotName } from "@openshop/addons";
import type { Node } from "@openshop/renderer";
import type { BlockComponent, Parts, StepComponent, ThemeParts } from "@openshop/storefront/compile";
import type { Addon } from "../addons/types.ts";
import { collect } from "../pages.ts";
import type { Db, Look } from "../types.ts";

/** A theme and where its files are. (While it is being installed, they aren't in its folder yet.) */
export type ThemeSource = Pick<Addon, "id" | "manifest"> & { dir: string };
/** `theme`: another one than the one in use. */
export interface Shown { theme?: Pick<Addon, "id" | "manifest"> | null }

/** Addons that show something in the shop now, the theme among them. */
async function showing(db: Db, o: Shown = {}): Promise<Pick<Addon, "id" | "manifest" | "slotsOff">[]> {
  const on = (await db.addons.find({ enabled: true }, { sort: { installedAt: 1 } })), theme = o.theme === undefined ? on.find((a) => a.manifest.type === "theme") ?? null : o.theme;
  return [...on.filter((a) => a.manifest.type === "extension" && a.active), ...(theme ? [theme] : [])];
}
export const blockId = (addon: string, block: string) => `${addon}/${block}`;

/** Everything that has to be compiled into the shop's pages. */
export async function partsNow(db: Db, folderOf: (id: string) => string, theme?: ThemeSource | null): Promise<Parts> {
  const list = await showing(db, { theme }), dirOf = (id: string) => (theme && theme.id === id ? theme.dir : folderOf(id));
  const steps = list.flatMap((a): StepComponent[] => (a.manifest.checkout?.steps ?? []).flatMap((s) => (s.component ? [{ step: `${a.id}:${s.id}`, addon: a.id, dir: dirOf(a.id), file: s.component }] : [])));
  const blocks = list.flatMap((a): BlockComponent[] => (a.manifest.storefront?.blocks ?? []).map((b) => ({ id: blockId(a.id, b.id), addon: a.id, dir: dirOf(a.id), file: b.component })));
  const t = list.find((a) => a.manifest.type === "theme"), m = t?.manifest.theme;
  const parts: ThemeParts | null = t && m ? { addon: t.id, dir: dirOf(t.id), ...(m.layout ? { layout: m.layout } : {}), styles: m.styles ?? [], pages: m.pages ?? {} } : null;
  return { steps, blocks, theme: parts };
}

export interface Extras { slots: Record<string, { block: string; settings: Record<string, unknown> }[]>; themeSettings: Record<string, unknown>; look: Look | null }
/** What the pages have to know besides. */
export async function extrasNow(db: Db, o: Shown = {}): Promise<Extras> {
  const list = await showing(db, o), slots: Extras["slots"] = {};
  for (const a of list) for (const s of a.manifest.storefront?.slots ?? []) {
    if (a.slotsOff?.includes(slotKey(s))) continue;
    const def = a.manifest.storefront!.blocks!.find((b) => b.id === s.block)!;
    (slots[s.slot] ??= []).push({ block: blockId(a.id, s.block), settings: withDefaults(blockFields(def).fields, s.settings ?? {}) });
  }
  const t = list.find((a) => a.manifest.type === "theme") as Addon | undefined;
  return { slots, themeSettings: t ? withDefaults(t.settings ?? [], (await db.addonState.get(t.id))?.values ?? {}) : {}, look: (t?.manifest.theme?.look as Look | undefined) ?? null };
}
/** Names one of an addon's places, for turning it off. */
export const slotKey = (s: { slot: SlotName; block: string }) => `${s.slot}/${s.block}`;

export interface BlockInfo { id: string; addon: string; title: string; description: string | null; fields: Field[] }
/** Blocks that can be put on pages now. */
export async function blocksNow(db: Db): Promise<BlockInfo[]> {
  return (await showing(db)).flatMap((a) => (a.manifest.storefront?.blocks ?? []).map((b: AddonBlock) => ({ id: blockId(a.id, b.id), addon: a.manifest.name, title: b.title, description: b.description ?? null, fields: blockFields(b).fields })));
}

/** Checks what was typed for blocks on a page. Blocks whose addon is gone stay as they are: it may come back. */
export async function checkBlocks(db: Db, nodes: Node[]): Promise<string[]> {
  const used = collect(nodes, "addonBlock");
  if (!used.length) return [];
  const defs = new Map((await db.addons.find({})).flatMap((a) => (a.manifest.storefront?.blocks ?? []).map((b) => [blockId(a.id, b.id), b] as const))), problems: string[] = [];
  for (const n of used) {
    const def = defs.get(String(n.props.block));
    if (!def) continue;
    // What an earlier version of the addon asked for isn't a mistake.
    const { fields } = blockFields(def), given = Object.fromEntries(Object.entries((n.props.settings ?? {}) as Record<string, unknown>).filter(([k]) => fields.some((f) => f.key === k))), r = checkValues(fields, given);
    n.props.settings = withDefaults(fields, r.values);
    for (const i of r.issues) problems.push(`${def.title}: ${fields.find((f) => f.key === i.field.split(".")[0])?.title ?? i.field} ${i.message}.`);
  }
  return problems;
}
