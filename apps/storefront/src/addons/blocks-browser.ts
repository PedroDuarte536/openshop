// The interactive blocks of addons, downloaded when a visitor gets near them. Written anew when the shop is compiled.
export const blocks: Record<string, { kind: "svelte" | "js"; load: () => Promise<{ default: any }> }> = {};
