import type { AddonManifest } from "./manifest.ts";

// What an addon can ask for. Every capability has a plain-language line for the owner; those that could do harm also
// say how. The owner must accept each of those before the addon is installed. Ids are stable: accepted risks are stored.

interface CapabilityDef { label: string; risk?: string }
type Group = Exclude<keyof NonNullable<AddonManifest["capabilities"]>, "network">;

export const CAPABILITIES: { [G in Group]: Record<NonNullable<NonNullable<AddonManifest["capabilities"]>[G]>[number], CapabilityDef> } = {
  data: {
    "products.read": { label: "Read products, categories and stock" },
    "products.write": { label: "Change products", risk: "It can change prices, stock and texts, or hide products." },
    "carts.read": { label: "Read what is in the cart and where it goes (country, postcode, town) during the checkout" },
    "orders.read": { label: "Read orders", risk: "It sees your customers' names, emails, addresses and what they bought." },
    "orders.write": { label: "Change orders", risk: "It can change any order, including marking it as paid or cancelled." },
    "customers.read": { label: "Read customers", risk: "It sees every customer's name, email and address." },
    "customers.write": { label: "Change customers", risk: "It can change or remove customer details." },
  },
  checkout: {
    steps: { label: "Add steps to the checkout" },
    charges: { label: "Add amounts to the order total, such as shipping" },
    replaceSteps: { label: "Replace OpenShop's own checkout steps", risk: "If it stops working, customers may not be able to order." },
  },
  storefront: {
    blocks: { label: "Show interactive parts of its own in the shop", risk: "Its code runs in your customers' browsers, where it could read what they type." },
    actions: { label: "Answer visitors' browsers while they are in the shop (for its own parts there)" },
  },
  backoffice: {
    screens: { label: "Add its own screens to the backoffice" },
    lists: { label: "Add columns, filters and buttons to your lists of orders, products and customers" },
  },
  secrets: {
    read: { label: "Read the keys and passwords you type into its settings", risk: "Normally OpenShop adds them to requests itself and the addon never sees them. This one can see them, and could pass them on." },
  },
};

export interface Capability { id: string; label: string; risk: string | null }
export interface Risk { id: string; label: string; risk: string }

const HOST = /^(\*\.)?(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*(:\d{1,5})?$/;
export const isHost = (h: string) => h === "*" || HOST.test(h);
/** Names and addresses that point at the server itself or its private network rather than at a service on the internet. */
export function isInternalHost(host: string): boolean {
  const name = host.replace(/^\*\./, "").replace(/:\d+$/, "");
  return !name.includes(".") || /^[\d.]+$/.test(name) || name.includes("[") || /\.(local|localhost|internal|lan|home|arpa)$/.test(name);
}

/** Every capability the manifest asks for, in the order the owner reads them. */
export function capabilitiesOf(m: Pick<AddonManifest, "capabilities"> & Partial<Pick<AddonManifest, "type">>): Capability[] {
  const out: Capability[] = m.type === "database" ? [{ id: "database", label: "Keep everything your shop knows", risk: "It runs inside OpenShop itself, not apart like other addons: it can read and change everything, your customers' data and the server's files too. A mistake in it can lose data." }] : m.type === "theme" ? [{ id: "theme", label: "Decide how every page of your shop looks", risk: "Its code runs in your customers' browsers, where it could read what they type. It can also leave things out that belong on a page." }] : [];
  const c = m.capabilities ?? {};
  for (const host of c.network ?? []) {
    out.push(host === "*" ? { id: "network:*", label: "Contact any server on the internet", risk: "Whatever it can read, it can send anywhere." }
      : { id: `network:${host}`, label: `Contact ${host}`, risk: isInternalHost(host) ? "This address is inside your own server or network, not a service on the internet." : null });
  }
  for (const [group, defs] of Object.entries(CAPABILITIES) as [Group, Record<string, CapabilityDef>][]) {
    for (const name of c[group] ?? []) if (defs[name]) out.push({ id: `${group}:${name}`, label: defs[name].label, risk: defs[name].risk ?? null });
  }
  return out;
}

export const risksOf = (m: Parameters<typeof capabilitiesOf>[0]): Risk[] => capabilitiesOf(m).filter((c): c is Risk => c.risk !== null);
