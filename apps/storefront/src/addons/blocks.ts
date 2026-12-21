// What addons show in the shop, by block id ("acme.gift/countdown"), as the pages are drawn with it. Like steps.ts, this
// file is written anew when the shop is compiled (tools/compile.ts).
export interface BlockPart { kind: "astro" | "svelte" | "js"; component?: any }
export const blocks: Record<string, BlockPart> = {};
