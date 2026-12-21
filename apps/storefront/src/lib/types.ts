// What the shop's API answers. Amounts are whole cents. The server works out every amount; the browser only shows them.
export interface Field {
  key: string; title: string; help: string | null; required: boolean;
  type: "text" | "multiline" | "email" | "url" | "number" | "integer" | "boolean" | "choice" | "choices";
  options?: Option[]; min?: number; max?: number; minLength?: number; maxLength?: number; default?: unknown;
  /** What browsers can fill in by themselves (the HTML autocomplete names). */
  autocomplete?: string;
}
/** `nowCents`: what is left of `cents` with the offers that would apply. */
export interface Option { value: string; label: string; help?: string; cents?: number; charge?: string; nowCents?: number }
export type Values = Record<string, unknown>;
export interface FieldIssue { field: string; message: string }

export interface OfferRef { discountId?: string; label: string; source: string; sourceLabel?: string }
export interface LineOffer extends OfferRef { unitCents: number; status: string; pending: boolean; condition?: { minSubtotalCents?: number; minQty?: number }; endsAt: string | null }
export interface Display { showOriginalPrice: boolean; showBadge: boolean; showAlternatives: boolean }
export interface CartItem {
  productId: string; name: string; href: string; image: string | null; qty: number; max: number;
  includes: { name: string; qty: number }[];
  /** Why it can't be ordered like this. */
  problem: string | null;
}
export interface CartLine { productId: string; qty: number; listCents: number; lineListCents: number; lineCents: number; appliedFrom: OfferRef | null; offers: LineOffer[] }
export interface Cart {
  /** How many things are in it. */
  count: number; items: CartItem[]; lines: CartLine[];
  timezone: string; display: Display; codes: string[]; selection: { scenario: string | null; declined: string[] };
  account: { name: string; email: string } | null; personalCodes: { code: string; label: string; description: string }[];
  /** The products. What comes on top is in the checkout. */
  subtotalCents: number; discountCents: number; totalCents: number; quote: string;
  applied: (OfferRef & { on: "products" | "costs"; cents: number; code?: string; pending?: boolean; remaining?: { amountCents?: number | null; orders?: number | null } })[];
  scenarios: { key: string; title: string; totalCents: number; savingsCents: number; selected: boolean; best: boolean }[];
  choices: { discountId: string; label: string; declined: boolean; totalIfToggled: number }[];
  /** `for`: what a code is for, when it isn't for products ("delivery"). */
  rejectedCodes: { code: string; reason: string; missingCents?: number; minQty?: number; for?: string }[];
  /** Offers on delivery and other costs that apply later, or when the order gets bigger. */
  waiting: { discountId: string; label: string; missingCents?: number; minQty?: number }[];
  /** Addons add costs in the checkout. */
  costsLater: boolean;
}

/** Something on top of the products. `cents` is what is paid; with `offers` on it, `listCents` is what it was before. */
export interface Charge { kind: string; option?: string; label: string; cents: number; listCents?: number; offers?: { label: string; code?: string }[] }
export interface Step {
  id: string; title: string; text: string | null; fields: Field[]; values: Values;
  done: boolean;
  /** What was answered, in words. */
  summary: { label: string; value: string }[];
  error: string | null;
  /** Anything the addon gives its own component. */
  data?: unknown;
  /** It brings its own component instead of a form. */
  component: boolean;
}
export interface Checkout extends Cart {
  steps: Step[]; charges: Charge[]; payCents: number;
  /** Everything is answered and can be ordered. */
  ready: boolean;
  /** Why nobody can order right now. */
  problem: string | null;
}

export interface PlacedOrder {
  id: string; number: string; status: string; createdAt: string; name: string;
  lines: { name: string; qty: number; listCents: number; lineCents: number; includes: { name: string; qty: number }[]; offers: { label: string; cents: number }[] }[];
  discounts: { label: string; code?: string; cents: number }[]; charges: Charge[]; subtotalCents: number; totalCents: number;
  answers: { title: string; items: { label: string; value: string }[] }[];
}
