import type { Collection, DataStore, Doc } from "@openshop/db";
import type { Node, SystemKey, Theme } from "@openshop/renderer";
import type { Discount } from "@openshop/pricing";
import type { ImportJob, ImportRow } from "./catalogue/import/types.ts";
import type { SearchMiss } from "./catalogue/search-misses.ts";
export type { ImportJob, ImportRow };
import type { PasswordPolicy } from "@openshop/iam";
import type { Addon, AddonDelivery, AddonLogEntry, AddonState } from "./addons/types.ts";

/** A property value: text, a choice option value, several option values, a number, or yes/no. */
export type AttrValue = string | number | boolean | string[];
/** A bundle sells several products as one. Its stock is derived from the components (never stored). */
export interface BundleSpec {
  components: { productId: string; qty: number }[];
  /** "sum": the price is the components' total, kept up to date; "manual": the owner's price. */
  priceMode: "sum" | "manual";
  /** "targeted": only offers that name this bundle apply; "all": shop-wide and category offers apply too. */
  offerScope: "targeted" | "all";
  /** List this bundle on its components' product pages ("As seen in these bundles"). */
  showOnComponents: boolean;
}
export interface Product extends Doc {
  name: string; price: number; active: boolean; stock: number; categoryId?: string | null; description?: string; images?: string[];
  sku?: string | null;
  /** Set when an import moved this product's SKU to a new product. */
  formerSku?: string | null;
  type?: "simple" | "bundle";
  attributes?: Record<string, AttrValue>;
  bundle?: BundleSpec | null;
  variantGroupId?: string | null; variantPosition?: number;
  /** Soft delete: products are never removed. A deleted product is always hidden (active: false). */
  deletedAt?: string | null; deletedBy?: string | null;
  version?: number; createdAt?: string; updatedAt?: string; updatedBy?: string;
}
export type AttributeType = "text" | "choice" | "multi" | "number" | "boolean";
export interface AttributeOption { value: string; label: string; position: number; swatch?: string | null }
/** A product property ("Colour", "Capacity"). `key` is immutable and used in product.attributes and in URLs. */
export interface AttributeDef extends Doc {
  key: string; label: string; type: AttributeType; unit?: string | null; options?: AttributeOption[];
  visibility: "public" | "internal"; filterable: boolean; searchable: boolean; showOnProduct: boolean; position: number;
  origin?: { importJobId: string } | null;
  version: number; createdAt: string; updatedAt: string;
}
/** Products linked as variants of each other. id = the handle. Values are always read from the member products. */
export interface VariantGroup extends Doc {
  name: string; differentiators: { key: string; order: "products" | "sorted" }[];
  version: number; createdAt: string; updatedAt: string; updatedBy: string;
}
/** id = normalised SKU, so the primary key keeps SKUs unique. */
export interface ProductSku extends Doc { productId: string }
export interface MetaDoc extends Doc { version: number }
/** id = a lock name; `expiresAt` lets a crashed holder's lock be taken over. */
export interface LockDoc extends Doc { holder: string; expiresAt: string }
/** id = SHA-256 of an imported image's bytes, so the same file is stored once. */
export interface MediaHash extends Doc { url: string; createdAt: string }
export interface Category extends Doc { name: string; slug: string }
/** Colours, fonts and corners. The currency symbol belongs to the shop, not to a design. */
export type Look = Omit<Theme, "currency">;
export interface Page extends Doc {
  slug: string; title: string; nodes: Node[];
  /** null: the shop's look. */
  theme: Look | null;
  /** "shop": between the shop's header and footer. "bare": the design brings its own, or needs none. */
  layout: "shop" | "bare";
  system?: SystemKey | null;
}

/** `price` is the catalogue (list) unit price. Orders placed before discounts existed only have `price`. */
export interface OrderLine {
  productId: string; name: string; price: number; qty: number; sku?: string;
  /** Bundles: what the bundle contained when it was sold, with each component's share of the line price. */
  bundle?: { components: { productId: string; sku?: string; name: string; qty: number; allocatedCents: number }[] };
  listPrice?: number; lineTotal?: number; discounts?: { discountId: string; label: string; amount: number }[];
}
export interface OrderDiscount { discountId: string; label: string; source: string; code?: string; amount: number; /** Off delivery or another cost, not off products. */ on?: "costs" }
/** The choice the shopper had between a code and the offers it replaces, and what they picked. */
export interface OrderChoice {
  discountId: string; code: string; options: { automatic: number; code: number }; best: "automatic" | "code"; selected: "automatic" | "code";
  /** How much more the shopper paid than the best option (0 when they took the best). */
  extra: number;
}
/** An address in parts, so that addons can work out delivery. `country` is an ISO 3166 code. */
export interface Address { line1: string; line2?: string; postcode?: string; city: string; country: string }
/** Something an addon added to the order's total. `kind` says what it is for (e.g. "delivery"), whichever addon it comes from. */
export interface OrderCharge {
  addonId: string; kind: string; label: string;
  /** What was chosen, for example "express". Together with the kind it is the tag offers use: delivery.express. */
  option?: string;
  /** What is paid for it. `listAmount` and `discounts` are there when an offer lowered it. */
  amount: number; listAmount?: number; discounts?: { discountId: string; label: string; code?: string; amount: number }[];
}
/** What the shopper answered in a checkout step of an addon. `values` are the addon's, `items` are for people. */
export interface OrderAnswer { addonId: string; step: string; title: string; values: Record<string, unknown>; items: { label: string; value: string }[] }
export interface Order extends Doc {
  /** Products after offers, and the charges. */
  lines: OrderLine[]; total: number; status: "pending" | "paid" | "shipped" | "cancelled";
  /** `address` is as it goes on a parcel; `delivery` has its parts (not on orders placed with a text only). */
  customer: { name: string; email: string; address: string; phone?: string }; delivery?: Address; createdAt: string;
  /** Reports keep charges apart from what products bring in: products are `total` minus `chargesTotal`. */
  charges?: OrderCharge[]; chargesTotal?: number; /** What offers took off them (not part of discountTotal). */ chargesDiscount?: number; answers?: OrderAnswer[];
  /** Addons that didn't answer, and that the shop's settings don't wait for: their steps and charges are missing. */
  withoutAddons?: string[];
  subtotal?: number; discountTotal?: number; discounts?: OrderDiscount[]; identityId?: string; customerId?: string | null; pricingVersion?: number;
  choice?: OrderChoice;
  /** Limited offers the shopper kept for later, and how much more they paid because of it. */
  savedForLater?: { discountId: string; label: string; extra: number }[];
}
export interface Customer extends Doc {
  email: string; name: string; address: string;
  /** Set once the customer has activated an account through an owner-generated link. */
  passwordHash?: string; activatedAt?: string | null;
  /** Bumped to sign out every session (password change, "sign out everywhere"). */
  sessionVersion?: number;
  createdAt?: string;
}
/** Owner-generated one-time link to set a password (no email server). Only the hash of the token is stored. */
export interface AccountLink extends Doc { customerId: string; purpose: "activate" | "reset"; tokenHash: string; expiresAt: string; usedAt: string | null; createdAt: string; createdBy: string }
/** A group of customers with its own offers (offers whose audience is this profile). Editing it applies to every member. */
export interface DiscountProfile extends Doc { name: string; publicLabel: string; description: string; status: "active" | "paused"; createdAt: string; updatedAt: string; version: number }
/** id = `${profileId}:${customerId}`. `validUntil` is an exclusive instant (null = no end). */
export interface ProfileMember extends Doc { profileId: string; customerId: string; validUntil: string | null; addedAt: string; addedBy: string }
/**
 * A shopper was shown a choice between a code and the offers it replaces.
 * id = `${cartId}:${discountId}` (or `order:${orderId}:${discountId}` for API orders). Outcome fields are set when an
 * order is placed. Holds no personal data.
 */
export interface ChoiceEvent extends Doc {
  cartId: string | null; discountId: string; code: string; shownAt: string;
  best: "automatic" | "code"; automaticCents: number; codeCents: number;
  orderId?: string; orderedAt?: string; selected?: "automatic" | "code"; extraCents?: number;
}
/** A cost addons add or added: id = its tag's first part ("delivery"). See costs.ts. */
export interface CostDoc extends Doc { title: string; options: { id: string; title: string }[]; addonName: string; joinedTo: string | null; orderedAt: string | null }
/** "Only one of these": offers in the same group never apply together. The offers hold the group's id. */
export interface OfferGroup extends Doc { name: string; createdAt: string; version: number }
export interface CartSelection { scenario: string | null; declined: string[] }
export interface Cart extends Doc {
  items: { productId: string; qty: number }[]; codes?: string[]; selection?: CartSelection | null;
  /** What was answered in the checkout so far, by step. Removed with the order, or with the cart after a month. */
  answers?: Record<string, Record<string, unknown>> | null;
  /** The order this cart became, and the quote it was placed with: asking again gives the same order. */
  placed?: { orderId: string; quote: string } | null;
  /** Held while an order is being placed, so that two clicks can't make two. */
  busyUntil?: number;
  updatedAt?: string;
}
/** A backoffice user (staff member). Exactly one user is the owner (`sudo`); no API can change who that is. */
export type StaffStatus = "invited" | "active" | "suspended" | "removed";
export interface User extends Doc {
  email: string; name: string;
  /** null while invited, and after removal. */
  passwordHash: string | null;
  status: StaffStatus;
  sudo: boolean;
  /** In every token as `sv`; incremented to end all of the user's sessions. */
  sessionVersion: number;
  version: number;
  /** Set at sign-in when "enforce the policy at next sign-in" finds a password that doesn't meet it. */
  mustChangePassword?: boolean;
  createdAt: string; createdBy: string | null;
  activatedAt: string | null; lastLoginAt: string | null;
  /** Soft delete: the record and its history are kept. */
  removedAt?: string | null; removedBy?: string | null;
}
/** A permission group. `permissions` is stored closed under `requires`. */
export interface StaffGroup extends Doc { name: string; description: string; permissions: string[]; template: string | null; createdAt: string; updatedAt: string; createdBy: string; version: number }
/** id = `${groupId}:${userId}`, so membership is unique and add/remove are idempotent. */
export interface StaffMembership extends Doc { groupId: string; userId: string; addedAt: string; addedBy: string }
/** Owner-generated one-time link (invite or password reset). Only the token's hash is stored. */
export interface StaffLink extends Doc {
  userId: string; purpose: "invite" | "reset"; tokenHash: string;
  expiresAt: string; usedAt: string | null; createdAt: string; createdBy: string;
  revokedAt: string | null; revokedBy: string | null;
}
/** id = normalised email. Reserves the email for one user (the DataStore only has unique primary keys). Kept after removal. */
export interface StaffEmail extends Doc { userId: string }
export interface SecuritySettings extends Doc {
  passwordPolicy: { staff: PasswordPolicy; customers: PasswordPolicy };
  enforceStaffPolicyAtSignIn: boolean;
  activityRetentionDays: 30 | 90 | 180 | 365;
  version: number; updatedAt: string | null; updatedBy: string | null;
}
export type ActivityKind =
  | "sign_in" | "sign_in_failed" | "sign_out" | "session_ended"
  | "link_created" | "link_opened" | "link_used" | "link_revoked" | "link_invalid"
  | "page_view" | "page_denied" | "api_denied" | "api_unauthenticated" | "change" | "dropped";
/** id = `${ISO time}~${random}`: the primary key is the time index. Built from explicit fields only (never whole documents). */
export interface ActivityEvent extends Doc {
  at: string; kind: ActivityKind; userId: string | null;
  ip?: string | null; userAgent?: string | null;
  /** Backoffice path (page views) or API route pattern (401/403). */
  path?: string | null; method?: string | null; feature?: string | null;
  permission?: string | null; reason?: string | null;
  targetUserId?: string | null; purpose?: string | null;
  action?: string | null; entity?: string | null; entityId?: string | null; auditId?: string | null;
  /** Aggregated events: how many times in this minute. */
  count?: number;
}

export interface DisplaySettings { showOriginalPrice: boolean; showBadge: boolean; showAlternatives: boolean }
export interface CheckoutSettings {
  /** Countries the shop delivers to (ISO 3166 codes). Empty: everywhere. */
  countries: string[];
  /** What happens while an addon that takes part in the checkout doesn't answer. Missing: "stop". */
  unavailable: Record<string, "stop" | "skip">;
}
export interface ShopSettings extends Doc {
  name: string;
  /** ISO 4217 code. */
  currency: string;
  /** The look of every page that has none of its own. */
  theme: Look;
  checkout: CheckoutSettings;
  timezone: string;
  /** False until an owner has confirmed the time zone (the backoffice shows a banner until then). */
  timezoneConfirmed: boolean;
  display: DisplaySettings;
  migrations?: Record<string, string>;
  /** What the shop looked like before the theme was last changed, to go back to. */
  themeBefore?: { id: string | null; look: Look; at: string } | null;
  updatedAt?: string; updatedBy?: string;
}
export type DiscountDoc = Discount & Doc;
/** id = the normalised code, so the primary key keeps codes unique across all offers. */
export interface VoucherCode extends Doc { discountId: string; kind: "shared" | "single"; usedCount: number; assignedCustomerId: string | null; createdAt: string }
/** id = hash of the normalised email. Counts non-cancelled orders (for "first N orders"). */
export interface Identity extends Doc { orders: number }
/** id = `${discountId}:${identityId}`. Per-customer usage of one offer. */
export interface DiscountUsage extends Doc { discountId: string; identityId: string; orders: number; amountCents: number }
/** id = `${discountId}:${orderId}`. */
export interface Redemption extends Doc {
  discountId: string; code: string | null; orderId: string; identityId: string; customerId: string | null;
  amountCents: number; state: "used" | "released"; at: string; releasedAt?: string;
}
export interface AuditEntry extends Doc { at: string; userId: string; action: string; entity: string; entityId: string; before?: unknown; after?: unknown }

export interface Db {
  products: Collection<Product>; categories: Collection<Category>; pages: Collection<Page>;
  orders: Collection<Order>; customers: Collection<Customer>; carts: Collection<Cart>; users: Collection<User>;
  settings: Collection<ShopSettings>; discounts: Collection<DiscountDoc>; voucherCodes: Collection<VoucherCode>;
  identities: Collection<Identity>; discountUsage: Collection<DiscountUsage>; redemptions: Collection<Redemption>; audit: Collection<AuditEntry>;
  accountLinks: Collection<AccountLink>; profiles: Collection<DiscountProfile>; profileMembers: Collection<ProfileMember>; choiceEvents: Collection<ChoiceEvent>;
  costs: Collection<CostDoc>; offerGroups: Collection<OfferGroup>;
  attributes: Collection<AttributeDef>; variantGroups: Collection<VariantGroup>; productSkus: Collection<ProductSku>; meta: Collection<MetaDoc>;
  locks: Collection<LockDoc>; importJobs: Collection<ImportJob>; importRows: Collection<ImportRow>; mediaHashes: Collection<MediaHash>;
  searchMisses: Collection<SearchMiss>;
  staffGroups: Collection<StaffGroup>; staffMemberships: Collection<StaffMembership>; staffLinks: Collection<StaffLink>; staffEmails: Collection<StaffEmail>;
  security: Collection<SecuritySettings>; activity: Collection<ActivityEvent>;
  addons: Collection<Addon>; addonState: Collection<AddonState>; addonDeliveries: Collection<AddonDelivery>; addonLog: Collection<AddonLogEntry>;
  /** The database itself: for batches across collections, and for addons' own tables. */
  store: DataStore;
}
export const openDb = (s: DataStore): Db => ({
  products: s.collection("products"), categories: s.collection("categories"), pages: s.collection("pages"),
  orders: s.collection("orders"), customers: s.collection("customers"), carts: s.collection("carts"), users: s.collection("users"),
  settings: s.collection("settings"), discounts: s.collection("discounts"), voucherCodes: s.collection("voucher_codes"),
  identities: s.collection("identities"), discountUsage: s.collection("discount_usage"), redemptions: s.collection("redemptions"), audit: s.collection("audit_log"),
  accountLinks: s.collection("account_links"), profiles: s.collection("discount_profiles"), profileMembers: s.collection("profile_members"), choiceEvents: s.collection("choice_events"),
  costs: s.collection("costs"), offerGroups: s.collection("offer_groups"),
  attributes: s.collection("attributes"), variantGroups: s.collection("variant_groups"), productSkus: s.collection("product_skus"), meta: s.collection("meta"),
  locks: s.collection("locks"), importJobs: s.collection("import_jobs"), importRows: s.collection("import_rows"), mediaHashes: s.collection("media_hashes"),
  searchMisses: s.collection("search_misses"),
  staffGroups: s.collection("staff_groups"), staffMemberships: s.collection("staff_memberships"), staffLinks: s.collection("staff_links"), staffEmails: s.collection("staff_emails"),
  security: s.collection("security_settings"), activity: s.collection("activity"),
  addons: s.collection("addons"), addonState: s.collection("addon_state"), addonDeliveries: s.collection("addon_deliveries"), addonLog: s.collection("addon_log"),
  store: s,
});
