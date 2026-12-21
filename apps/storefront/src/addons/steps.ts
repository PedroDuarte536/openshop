// Checkout steps that bring their own component, by step id. When the shop is compiled, this file is written anew with
// the components of the addons that are on (tools/compile.ts).
import type { Component } from "svelte";

export const stepComponents: Record<string, () => Promise<{ default: Component<any> }>> = {};
