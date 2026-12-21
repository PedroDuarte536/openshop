import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router, type ActivatedRouteSnapshot } from '@angular/router';
import { Observable, catchError, finalize, map, of, shareReplay, tap } from 'rxjs';
import { FEATURES, satisfies, type GroupTemplate, type PasswordPolicy, type PermissionDef, type Requirement } from '@openshop/iam';
import type { Node, Theme } from '@openshop/renderer';
import type { Discount, DiscountData, DiscountState, PricingResult } from '@openshop/pricing';
import { UI } from './config';
import { currency } from './money';

export type AttrValue = string | number | boolean | string[];
export interface BundleSpec { components: { productId: string; qty: number }[]; priceMode: 'sum' | 'manual'; offerScope: 'targeted' | 'all'; showOnComponents: boolean }
export interface ProductExtras {
  available: number; limitedBy?: { id: string; name: string } | null; componentsTotal?: number | null; containsDeleted?: boolean;
  variantGroup?: { id: string; name: string } | null;
}
export interface Product {
  id: string; name: string; price: number; active: boolean; stock: number; categoryId?: string | null; description?: string; images?: string[];
  sku?: string | null; type?: 'simple' | 'bundle'; attributes?: Record<string, AttrValue>; bundle?: BundleSpec | null;
  /** What addons keep on the product: addon id -> key -> value. */
  addonValues?: Record<string, Record<string, unknown>>;
  variantGroupId?: string | null; variantPosition?: number; deletedAt?: string | null; version?: number; updatedAt?: string; extras?: ProductExtras;
}
/** The short form used by pickers and lookups. */
export interface ProductSummary { id: string; name: string; sku: string | null; price: number; active: boolean; deleted: boolean; type: 'simple' | 'bundle'; categoryId: string | null; image: string | null; available: number; variantGroupId: string | null }
export interface FacetValue { value: string; label: string; count: number; swatch?: string | null }
export interface Facets {
  categories: { id: string | null; slug: string | null; name: string; count: number }[];
  price: { min: number; max: number } | null;
  stock: { in: number; low: number; out: number };
  status: { visible: number; hidden: number; deleted: number };
  types: { simple: number; bundle: number };
  variants?: number;
  missing: { image: number; sku: number; category: number; description: number };
  attributes: { key: string; label: string; type: AttributeType; unit: string | null; values: FacetValue[]; range?: { min: number; max: number } }[];
}
export interface ProductPage<T = Product> { items: T[]; total: number; facets?: Facets; corrected?: string | null }
export type AttributeType = 'text' | 'choice' | 'multi' | 'number' | 'boolean';
export interface AttributeOption { value: string; label: string; position?: number; swatch?: string | null }
export interface AttributeDef {
  id: string; key: string; label: string; type: AttributeType; unit?: string | null; options?: AttributeOption[];
  visibility: 'public' | 'internal'; filterable: boolean; searchable: boolean; showOnProduct: boolean; position: number; version: number;
  usedBy?: number; variantGroups?: string[]; origin?: { importJobId: string } | null;
}
export type AttributeInput = Partial<Omit<AttributeDef, 'id' | 'version' | 'usedBy' | 'variantGroups' | 'origin' | 'options'>> & { label: string; type: AttributeType; options?: { value?: string; label: string; swatch?: string | null }[] };
export interface ImportOptions {
  mode: 'upsert' | 'update' | 'create'; missing: 'leave' | 'hide'; empty: 'leave' | 'clear'; stock: 'set' | 'skip';
  newVisible: boolean; createCategories: boolean; createProperties: boolean; addChoiceValues: boolean; stopOnError: boolean;
  /** https:// photos: download a copy (default) or keep links. */
  remoteImages?: 'download' | 'link';
}
export type NewPropertyType = 'text' | 'choice' | 'number' | 'boolean';
export interface ImportPreview {
  create: number; update: number; unchanged: number; errors: number; deletedMatches: number; undecided: number; warnings: string[];
  newProperties: { key: string; label: string; type: string; public: boolean; locked: boolean; publicInFile: boolean; values?: number }[]; newOptions: Record<string, string[]>; newCategories: string[];
  toHide: number; catalogueSize: number; at: string;
}
/** Limits configured on the server, shown in hints. */
export interface CatalogueLimits { importMaxMb: number; importMaxRows: number; uploadMaxMb: number }

export interface ImportJob {
  id: string; status: 'uploaded' | 'previewed' | 'committing' | 'done' | 'failed' | 'cancelled' | 'interrupted';
  format: 'csv' | 'json'; filename: string; rowCount: number; columns: string[]; mapping: Record<string, string>;
  newProperties: Record<string, { label: string; type: NewPropertyType }>; preset: string | null; options: ImportOptions;
  csv?: { delimiter: string; decimal: string; encoding: string };
  preview?: ImportPreview; progress?: { done: number; total: number };
  result?: { created: number; updated: number; unchanged: number; restored: number; hidden: number; conflicts: number; failed: number; skipped: number };
  error?: string | null; createdAt: string; updatedAt: string;
  sample?: Record<string, unknown>[];
  targets?: { fields: { value: string; label: string }[]; properties: { value: string; label: string; type: string }[] };
  presets?: { key: string; name: string }[];
}
export interface ImportRowView {
  row: number; action: 'create' | 'update' | 'unchanged' | 'error' | null; state: string; message: string | null; productId: string | null;
  name: string | null; sku: string | null; errors: { column: string; message: string }[]; warnings: string[];
  diff: Record<string, [unknown, unknown]> | null; deletedMatch: { productId: string; name: string; deletedAt: string; decision: 'restore' | 'new' | 'skip' | null } | null;
}
export interface Differentiator { key: string; order?: 'products' | 'sorted' }
export interface VariantBadge { label: string; state: 'selected' | 'link' | 'disabled'; productId?: string; soldOut?: boolean; swatch?: string | null }
export interface VariantConflict { productId: string; name: string; withProductId: string; withName: string; values: string; message: string }
export interface VariantGroupView {
  id: string; name: string; version: number;
  differentiators: (Differentiator & { label: string; type: AttributeType; visibility: 'public' | 'internal' })[];
  members: { id: string; name: string; sku: string | null; price: number; active: boolean; deleted: boolean; position: number | null; available: number; values: Record<string, string> }[];
  warnings: { duplicates: string[]; useless: string[]; unreachable: { id: string; name: string }[] };
}
export interface VariantSuggestion {
  products: { id: string; name: string; active: boolean; inGroup: string | null }[];
  properties: { key: string; label: string; type: AttributeType; visibility: 'public' | 'internal'; usable: boolean; varies: boolean; values: Record<string, string> }[];
  preview: { duplicates: VariantConflict[]; useless: string[]; unreachable: { id: string; name: string }[]; selector: { key: string; label: string; badges: VariantBadge[] }[] } | null;
}
export interface DeleteImpact {
  bundles: { id: string; name: string; active: boolean; priceMode: 'sum' | 'manual' }[];
  variantGroup: { id: string; name: string; valuesLost: { property: string; value: string }[] } | null;
  offers: { id: string; name: string; state: DiscountState }[];
  openOrders: number;
}
export interface Category { id: string; name: string; slug: string }
export interface OrderLine {
  name: string; qty: number; price: number; listPrice?: number; lineTotal?: number; discounts?: { discountId: string; label: string; amount: number }[]; sku?: string;
  /** Bundles: what was inside when sold. */
  bundle?: { components: { productId: string; sku?: string; name: string; qty: number; allocatedCents: number }[] };
}
export interface Order {
  id: string; total: number; status: string; createdAt: string; customer: { name: string; email: string; address: string; phone?: string }; lines: OrderLine[];
  /** What addons added to the total, and what was answered in their checkout steps. */
  charges?: { addonId: string; kind: string; label: string; amount: number; listAmount?: number; discounts?: { discountId: string; label: string; code?: string; amount: number }[] }[]; chargesTotal?: number; chargesDiscount?: number;
  answers?: { addonId: string; step: string; title: string; items: { label: string; value: string }[] }[]; withoutAddons?: string[];
  subtotal?: number; discountTotal?: number; discounts?: { discountId: string; label: string; source: string; code?: string; amount: number; on?: 'costs' }[];
  /** What addons keep on the order. */
  addons?: { addon: string; name: string; items: { title: string; value: string }[] }[]; addonValues?: Record<string, Record<string, unknown>>;
}
export interface Customer { id: string; email: string; name: string; address: string; addonValues?: Record<string, Record<string, unknown>>; activated: boolean; activatedAt?: string | null; createdAt?: string; profiles?: { id: string; name: string }[] }
export interface CustomerDetail extends Customer {
  pendingLink: { purpose: 'activate' | 'reset'; expiresAt: string } | null;
  profiles: { id: string; name: string; publicLabel: string; status: string; validUntil: string | null }[];
  personalOffers: { id: string; name: string; state: DiscountState; effect: string }[];
  codes: { code: string; discountId: string; offer: string; kind: string; usedCount: number }[];
  usage: { discountId: string; offer: string; orders: number; amount: number }[];
  identityOrders: number;
  orders: { id: string; createdAt: string; status: string; total: number; discountTotal: number }[];
}
export interface AccountLink { path: string; url: string | null; expiresAt: string }
export interface Profile {
  id: string; name: string; publicLabel: string; description: string; status: 'active' | 'paused'; version: number;
  memberCount: number; activeMembers: number; rules: { id: string; name: string; label: string; state: DiscountState; effect: string }[]; affectedMembers?: number;
  /** Offers for everyone but these members. */
  excludedFrom?: { id: string; name: string }[];
}
export interface ProfileMember { customerId: string; email: string; name: string; activated: boolean; validUntil: string | null; addedAt: string }
export interface Totals { orders: number; ordersWithDiscount: number; revenue: number; grossRevenue: number; discountCost: number; avgDiscount: number; avgOrderValue: number; discountShare: number;
  /** Delivery and whatever else was charged on top of the products (not in the revenue), and what offers took off that. */
  charges: number; chargesDiscount: number }
export interface ChoiceStats { shown: number; ordered: number; notOrdered: number; tookBest: number; choseCodePayingMore: number; choseAutomaticPayingMore: number; lessFavourable: number; lessFavourableRate: number; codeChosen: number; extraPaid: number; avgExtraWhenLessFavourable: number }
export interface Summary extends Totals { from: string; to: string; timezone: string; previous: Totals; chargesByKind: { kind: string; title: string; orders: number; amount: number; given: number }[]; choices: ChoiceStats; savedForLater: { orders: number; extraPaid: number } }
export interface DayRow { day: string; orders: number; ordersWithDiscount: number; revenue: number; discountCost: number; charges: number; chargesDiscount: number }
export interface OfferRow { discountId: string; name: string; label: string; campaign: string | null; trigger: string; orders: number; discountCost: number; revenue: number; avgOrderValue: number }
export interface CampaignRow { campaign: string; orders: number; discountCost: number; revenue: number; avgOrderValue: number }
export interface ChoiceRow extends ChoiceStats { discountId: string; name: string; label: string; campaign: string | null; code: string }
export interface ChoiceDay extends ChoiceStats { day: string }
export interface SavedRow { discountId: string; name: string; orders: number; extraPaid: number }
/** A shop search that found nothing: how often, on how many days, and what the same words find today. */
export interface SearchMissRow { q: string; count: number; days: number; lastAt: string; findsNow: number }
/** A cost addons add to orders, with its tag, who adds it now, and the offers on exactly it. */
export interface CostUse { orders: number; amount: number; given: number }
export interface CostOffer { id: string; name: string; state: DiscountState; resting: boolean }
export interface Cost { tag: string; title: string; addedBy: { id: string; name: string }[]; lastAddedBy: string | null; joinedTo: string | null; offers: CostOffer[]; last30: CostUse; options: { tag: string; title: string; now: boolean; offers: CostOffer[]; last30: CostUse }[] }
/** "Only one of these". `combinations`: how many a cart could have at worst, and how many are compared. */
export interface OfferGroup { id: string; name: string; version: number; offers: { id: string; name: string; state: DiscountState }[] }
export interface OfferGroups { items: OfferGroup[]; combinations: { worst: number; most: number }; id?: string }
/** `resting`: for a cost that nothing adds right now. */
export type DiscountView = Discount & { state: DiscountState; resting?: boolean; codeCount?: number; createdAt?: string; updatedAt?: string; version: number };
/** What the API accepts: the offer definition without the derived instants. */
export type DiscountInput = Omit<DiscountData, 'startsAt' | 'endsAt' | 'schedule'> & { schedule: { start: string | null; end: string | null } };
export interface Page<T> { items: T[]; total: number }
export interface VoucherCode { id: string; discountId: string; kind: 'shared' | 'single'; usedCount: number; createdAt: string }
export interface Redemption { orderId: string; at: string; code: string | null; amount: number; state: 'used' | 'released'; customerEmail: string | null; orderTotal: number | null }
export interface Display { showOriginalPrice: boolean; showBadge: boolean; showAlternatives: boolean }
export interface CheckoutSettings { countries: string[]; unavailable: Record<string, 'stop' | 'skip'> }
export interface SettingsChoices { currencies: { code: string; name: string }[]; countries: { code: string; name: string }[]; checkoutAddons: { id: string; name: string; steps: { id: string; title: string; replaces: string | null }[]; charges: { kind: string; title: string }[] }[] }
export interface Settings { name: string; currency: string; currencySymbol: string; checkout: CheckoutSettings; timezone: string; timezoneConfirmed: boolean; display: Display; serverTimezone: string; offset: string; nowLocal: string }
export interface ZoneChange { id: string; name: string; startsAt: string; endsAt: string | null; newStartsAt: string; newEndsAt: string | null }
export interface SimulateInput { items: { productId: string; qty: number }[]; email?: string | null; customerId?: string | null; codes?: string[]; costs?: { tag: string; cents: number }[]; at?: string | null; selection?: { scenario?: string | null; declined?: string[] } }
export interface SimulateResult { at: string; atLocal: string; timezone: string; result: PricingResult; groups: Record<string, string> }
export interface AuditEntry { id: string; at: string; userId: string; userName?: string | null; action: string; entity: string; entityId: string }
export type SystemKey = 'header' | 'footer' | 'product' | 'category' | 'search';
/** The look every page shares, and what the shop is called. */
export interface Look { name: string; currency: string; theme: Theme }
/** Whether visitors have the newest pages. */
export interface SiteStatus { state: 'published' | 'publishing' | 'failed' | 'off'; done: number; total: number; publishedAt: string | null; pages: number; error: { message: string; log: string | null; at: string } | null; problems: { address: string; message: string }[] }
/** A theme that is installed: what it draws, and the look that goes with it. */
export interface ThemeInfo { id: string; name: string; description: string | null; version: string; developer: string; inUse: boolean; look: Theme | null; draws: { layout: boolean; pages: string[] }; blocks: string[]; hasSettings: boolean }
export interface Themes { current: string | null; items: ThemeInfo[]; before: { id: string | null; name: string | null; at: string } | null; look: Theme }
/** The name of the theme in use, if it draws one of the essential pages without the page builder's design. */
export function drawnByTheme(t: Themes | null, system: string | null | undefined): string | null {
  const x = t?.items.find((i) => i.inUse);
  return x && system && (system === 'header' || system === 'footer' ? x.draws.layout : x.draws.pages.includes(system)) ? x.name : null;
}
/** Something an addon or a theme brings that can be put on pages. */
export interface BlockInfo { id: string; addon: string; title: string; description: string | null; fields: AddonField[] }
export interface PageSummary { id: string; slug: string; title: string; theme?: Theme | null; layout?: 'shop' | 'bare'; nodes?: Node[]; system?: SystemKey | null }
export interface PageInput { slug: string; title: string; theme?: Partial<Theme> | null; layout?: 'shop' | 'bare'; nodes: Node[] }
export type ProductInput = Partial<Omit<Product, 'id' | 'extras' | 'deletedAt' | 'variantGroupId' | 'variantPosition' | 'updatedAt'>>;

// ---- staff accounts (IAM) ----
export interface Me {
  id: string; email: string; name: string; sudo: boolean; permissions: string[]; mustChangePassword: boolean; currencySymbol?: string; shopUrl?: string | null;
  owner: { name: string }; passwordPolicy: PasswordPolicy; passwordRules: string[]; activityRetentionDays: number;
}
export type StaffStatus = 'invited' | 'active' | 'suspended' | 'removed';
export interface StaffMember {
  id: string; email: string; name: string; status: StaffStatus; sudo: boolean; version: number; mustChangePassword: boolean;
  createdAt: string | null; activatedAt: string | null; lastLoginAt: string | null; removedAt: string | null;
  groups: { id: string; name: string }[]; permissions: string[]; pendingLink: { purpose: 'invite' | 'reset'; expiresAt: string } | null; inviteExpired: boolean;
}
export interface StaffLinkInfo { id: string; purpose: 'invite' | 'reset'; createdAt: string; createdBy: string; expiresAt: string; state: 'pending' | 'used' | 'revoked' | 'expired'; stateAt: string | null; revokedBy: string | null }
export interface StaffDetail extends StaffMember {
  createdByName: string | null; removedByName: string | null;
  permissionSources: { id: string; area: string; label: string; granted: boolean; groups: { id: string; name: string }[] }[];
  links: StaffLinkInfo[];
}
export interface NewLink { path: string; url: string | null; expiresAt: string; purpose: 'invite' | 'reset' }
export interface StaffGroup {
  id: string; name: string; description: string; permissions: string[]; template: string | null; version: number; updatedAt?: string;
  memberCount: number; members: { id: string; name: string; email: string; status: StaffStatus }[]; affectedMembers?: number; warning?: string;
}
export interface PermissionCatalog { areas: { id: string; label: string }[]; permissions: PermissionDef[]; templates: GroupTemplate[]; sudoOnly: string[] }
export type ActivityKind = 'sign_in' | 'sign_in_failed' | 'sign_out' | 'session_ended' | 'link_created' | 'link_opened' | 'link_used' | 'link_revoked' | 'link_invalid'
  | 'page_view' | 'page_denied' | 'api_denied' | 'api_unauthenticated' | 'change' | 'dropped';
export interface ActivityItem {
  id: string; at: string; kind: ActivityKind; userId: string | null; userName: string | null; userStatus: StaffStatus | null;
  targetUserId?: string | null; targetName?: string | null; ip?: string | null; userAgent?: string | null; path?: string | null; method?: string | null;
  feature?: string | null; permission?: string | null; reason?: string | null; purpose?: string | null; action?: string | null; entity?: string | null;
  entityId?: string | null; auditId?: string | null; count?: number;
}
export interface ActivityQuery { kinds?: string; userId?: string; ip?: string; from?: string; to?: string; q?: string; before?: string; limit?: number }
export interface SecuritySettingsView {
  passwordPolicy: { staff: PasswordPolicy; customers: PasswordPolicy }; enforceStaffPolicyAtSignIn: boolean; activityRetentionDays: number;
  version: number; updatedAt: string | null; bounds: { minLength: { min: number; max: number }; retention: number[] };
}
export interface LinkInfo { purpose: 'invite' | 'reset'; email: string; name: string; shopName: string; expiresAt: string; passwordPolicy: PasswordPolicy; rules: string[] }
export interface AddonCapability { id: string; label: string; risk: string | null }
export interface AddonRisk { id: string; label: string; risk: string }
export interface AddonManifest { id: string; type: 'extension' | 'theme' | 'database'; name: string; description?: string; version: string; developer: { name: string; url?: string; email?: string }; homepage?: string; license?: string; openshop: string; events?: string[]; storefront?: { blocks?: { id: string; title: string }[]; slots?: { slot: string; block: string }[] }; checkout?: { steps?: { id: string; title: string; component?: string }[] } }
export interface AddonDependency { name: string; version: string }
export type AddonStatus = 'on' | 'off' | 'waiting' | 'halted' | 'changed' | 'missing' | 'incompatible' | 'installed';
export interface AddonView {
  id: string; manifest: AddonManifest; status: AddonStatus; edited: boolean; enabled: boolean; source: 'zip' | 'folder'; fingerprint: string; files: number; bytes: number;
  /** Required settings without a value. */
  missing: string[]; hasSettings: boolean; failedEvents: number; halted?: { at: string; reason: string } | null;
  capabilities: AddonCapability[]; acceptedRisks: (AddonRisk & { version: string; at: string })[]; dependencies: AddonDependency[]; installedAt: string; updatedAt: string;
  /** Only for a single addon. */
  storage?: { collections: { name: string; count: number }[]; fields: { record: 'order' | 'product' | 'customer'; title: string }[] };
  /** Offers on what only this addon adds: without it they rest. */
  offers?: { id: string; name: string; active: boolean }[];
  slotsOff?: string[];
  /** What it puts into the screens of the backoffice, to turn off one by one. */
  places?: { key: string; title: string; where: string }[];
}
export type RecordKind = 'order' | 'product' | 'customer';
/** A page of an addon this person may open: a screen with a menu entry, a panel on a record's page, or a card on the start page. */
export interface AddonPageRef { addon: string; name: string; kind: 'screen' | 'panel' | 'card'; id: string; title: string; on: RecordKind | null; version: string; url: string; at?: number }
/** A button for selected records. `opens`: one of the addon's screens. */
export interface AddonButtonRef { addon: string; name: string; id: string; title: string; on: RecordKind; action: boolean; opens: string | null }
export interface AddonListRef { addon: string; name: string; on: RecordKind; columns: AddonField[]; filters: AddonField[] }
export interface AddonProductFields { addon: string; name: string; fields: (AddonField & { editable: boolean })[] }
/** Something the addon said that doesn't stop what you did. */
export interface Noticed { notice: string | null }
export interface AddonField {
  key: string; title: string; help: string | null; required: boolean;
  type: 'text' | 'multiline' | 'email' | 'url' | 'secret' | 'number' | 'integer' | 'boolean' | 'choice' | 'choices' | 'table';
  options?: { value: string; label: string }[]; min?: number; max?: number; minLength?: number; maxLength?: number; columns?: AddonField[]; minItems?: number; maxItems?: number;
}
export interface AddonSettings { id: string; name: string; fields: AddonField[]; values: Record<string, unknown>; version: number; secrets: Record<string, { set: boolean; usable: boolean; at: string | null }> }
/** A database the shop can use. One is in use at a time. */
export interface DatabaseDriver { id: string; name: string; description: string; version: string; developer: string; included: boolean; fields: (AddonField & { default?: unknown })[]; values: Record<string, unknown> }
export interface DatabaseMove {
  /** closing: the last part, in which changes wait. */
  state: 'copying' | 'closing' | 'done' | 'failed' | 'cancelled'; from: { name: string; about: string }; to: { driver: string; name: string; about: string };
  progress: { pass: number; collection: string | null; documents: number; total: number; different: number | null }; startedAt: string; endedAt: string | null; error: string | null;
}
export interface DatabaseState { current: { driver: string; name: string; about: string; since: string | null; fromEnvironment: boolean }; drivers: DatabaseDriver[]; move: DatabaseMove | null; servers: number }
export interface DatabaseTarget { driver: string; values: Record<string, unknown>; secrets: Record<string, string> }
export interface DatabaseCheck { name: string; about: string; found: { kind: 'empty' | 'unfinished' | 'shop'; name?: string; products?: number; orders?: number; customers?: number; movedAt?: string } }
export interface AddonLogLine { id: string; at: string; level: 'info' | 'warn' | 'error'; source: 'addon' | 'openshop'; message: string }
export interface AddonEvent { id: string; type: string; at: string; state: 'pending' | 'done' | 'failed'; attempts: number; nextAt: string; error: string | null; data: Record<string, unknown> }
export interface AddonEvents { counts: { pending: number; done: number; failed: number }; items: AddonEvent[] }
export interface AddonFolder { folder: string; name: string | null; version: string | null; problem: string | null }
export interface AddonKept { id: string; name: string; version: string | null; removedAt: string | null }
export interface AddonList { items: AddonView[]; folders: AddonFolder[]; kept: AddonKept[]; apiVersion: string; developerMode: boolean; maxZipMb: number; folder: string }
export interface AddonReview {
  manifest: AddonManifest; fingerprint: string; files: number; bytes: number; action: 'install' | 'upgrade' | 'downgrade' | 'replace' | 'unchanged'; installedVersion: string | null;
  capabilities: (AddonCapability & { isNew: boolean })[]; risks: AddonRisk[]; dependencies: AddonDependency[]; notes: string[];
}
/** An addon package: a zip (base64), or the name of a folder in the server's addons folder. */
export type AddonSource = { zip: string } | { folder: string };
export interface FullAuditEntry extends AuditEntry { before?: unknown; after?: unknown }
/** Where the guard sent the user, for the No access page. */
export interface Denied { feature: string | null; perm: Requirement; url: string }

const KEY = 'openshop.token';

@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);
  private injector = inject(Injector);
  token = signal<string | null>(read());
  /** The signed-in staff member and their permissions (from /api/me). The server checks every request; this is for the UI. */
  me = signal<Me | null>(null);
  denied = signal<Denied | null>(null);
  private principal = computed(() => { const m = this.me(); return m ? { sudo: m.sudo, perms: new Set(m.permissions) } : null; });
  private loading: Observable<Me> | null = null;

  login = (email: string, password: string) =>
    this.http.post<{ token: string; mustChangePassword?: boolean }>('/api/auth/login', { email, password }).pipe(tap((r) => { this.setToken(r.token); this.me.set(null); }));
  setToken(t: string | null) { this.token.set(t); write(t); }
  /** Signs out: tells the server (for the activity log) and forgets the session. */
  logout(tellServer = true) {
    if (tellServer && this.token()) this.http.post('/api/auth/logout', {}).subscribe({ error: () => undefined });
    this.setToken(null); this.me.set(null); this.loading = null; this.addonPages.set([]); this.addonButtons.set([]); this.addonLists.set([]); this.addonPagesLoaded.set(false);
  }
  can(req: Requirement) { return satisfies(this.principal(), req); }
  /** The current user, loaded once per session (and again by refreshMe). */
  ensureMe(): Observable<Me> {
    const m = this.me();
    if (m) return of(m);
    this.loading ??= this.http.get<Me>('/api/me').pipe(tap((x) => { currency.set(x.currencySymbol ?? '€'); this.me.set(x); }), finalize(() => { this.loading = null; }), shareReplay(1));
    return this.loading;
  }
  /** Reloads permissions; if the current screen is no longer allowed, its guard runs again and shows No access. */
  refreshMe() {
    if (!this.token()) return;
    this.http.get<Me>('/api/me').subscribe({
      next: (m) => {
        this.me.set(m);
        const router = this.injector.get(Router);
        let r: ActivatedRouteSnapshot | null = router.routerState.snapshot.root;
        while (r?.firstChild) r = r.firstChild;
        const perm = r?.data?.['perm'] as Requirement | undefined;
        if (perm && !this.can(perm)) router.navigateByUrl(router.url, { onSameUrlNavigation: 'reload' });
      },
      error: () => undefined,
    });
  }
  /** The first screen this user may open (menu order), or the "No access yet" page. */
  landing(): string {
    const f = [...FEATURES.filter((x) => x.menu === 'main'), ...FEATURES.filter((x) => x.menu === 'foot' && x.id !== 'account')].find((x) => this.can(x.perm));
    return f ? `/${f.path}` : '/welcome';
  }

  // staff: self
  myself = () => this.http.get<Me>('/api/me');
  changePassword = (current: string, password: string) => this.http.post<{ token: string }>('/api/me/password', { current, password }).pipe(tap((r) => this.setToken(r.token)));
  signOutEverywhere = () => this.http.post<void>('/api/me/sign-out-everywhere', {});
  beacon = (b: { kind: 'page_view' | 'page_denied'; path: string; feature?: string | null; permission?: string | null }) => this.http.post<void>('/api/activity/beacon', b);
  inspectLink = (token: string) => this.http.post<LinkInfo>('/api/auth/links/inspect', { token });
  consumeLink = (token: string, password: string) => this.http.post<{ token: string | null; status: StaffStatus }>('/api/auth/links/consume', { token, password });
  // staff: owner only
  permissionCatalog = () => this.http.get<PermissionCatalog>('/api/permissions');
  staff = (status: 'active' | 'removed' | 'all' = 'active') => this.http.get<Page<StaffMember>>('/api/staff', { params: { status } });
  staffMember = (id: string) => this.http.get<StaffDetail>(`/api/staff/${id}`);
  invite = (b: { email: string; name: string; groupIds: string[] }) => this.http.post<{ member: StaffDetail; link: NewLink }>('/api/staff', b);
  restoreStaff = (id: string) => this.http.post<{ member: StaffDetail; link: NewLink }>(`/api/staff/${id}/restore`, {});
  renameStaff = (id: string, name: string, version: number) => this.http.patch<StaffDetail>(`/api/staff/${id}`, { name, version });
  setStaffGroups = (id: string, groupIds: string[]) => this.http.put<StaffDetail>(`/api/staff/${id}/groups`, { groupIds });
  staffLink = (id: string, purpose: 'invite' | 'reset') => this.http.post<NewLink>(`/api/staff/${id}/links`, { purpose });
  revokeStaffLinks = (id: string) => this.http.post<{ revoked: number }>(`/api/staff/${id}/links/revoke`, {});
  staffAction = (id: string, action: 'suspend' | 'reactivate' | 'sign-out') => this.http.post<StaffDetail>(`/api/staff/${id}/${action}`, {});
  removeStaff = (id: string) => this.http.delete<void>(`/api/staff/${id}`);
  groups = () => this.http.get<StaffGroup[]>('/api/staff-groups');
  group = (id: string) => this.http.get<StaffGroup>(`/api/staff-groups/${id}`);
  createGroup = (b: { name: string; description: string; permissions: string[]; template?: string | null }) => this.http.post<StaffGroup>('/api/staff-groups', b);
  updateGroup = (id: string, b: { name?: string; description?: string; permissions?: string[]; version: number }) => this.http.patch<StaffGroup>(`/api/staff-groups/${id}`, b);
  deleteGroup = (id: string) => this.http.delete<void>(`/api/staff-groups/${id}`);
  groupMembers = (id: string, b: { add?: string[]; remove?: string[] }) => this.http.post<StaffGroup & { added: number; removed: number }>(`/api/staff-groups/${id}/members`, b);
  activity = (q: ActivityQuery) => this.http.get<{ items: ActivityItem[]; next: string | null }>('/api/activity', { params: clean(q) });
  activityChange = (auditId: string) => this.http.get<FullAuditEntry>(`/api/activity/changes/${auditId}`);
  securitySettings = () => this.http.get<SecuritySettingsView>('/api/security-settings');
  updateSecuritySettings = (b: { passwordPolicy?: { staff?: PasswordPolicy; customers?: PasswordPolicy }; enforceStaffPolicyAtSignIn?: boolean; activityRetentionDays?: number; version: number }) =>
    this.http.patch<SecuritySettingsView>('/api/security-settings', b);

  /** The product search: text, filters (f.<key> for properties), sort and paging; with counts per filter value. */
  searchProducts = (params: Record<string, string>) => this.http.get<ProductPage>('/api/products', { params });
  /** Short product rows for pickers and lookups (by `ids`, or a search). */
  productSummaries = (params: Record<string, string>) => this.http.get<ProductPage<ProductSummary>>('/api/products', { params: { view: 'summary', facets: 'false', ...params } });
  lookupProducts = (ids: string[]) => this.productSummaries({ ids: ids.join(','), limit: '200' });
  product = (id: string) => this.http.get<Product>(`/api/products/${id}`);
  createProduct = (p: ProductInput) => this.http.post<Product>('/api/products', p);
  updateProduct = (id: string, p: ProductInput & { version?: number }) => this.http.patch<Product>(`/api/products/${id}`, p);
  /** Products are never removed: this deletes (softly) a hidden product, with a decision for each bundle containing it. */
  deleteProduct = (id: string, bundles: Record<string, 'keep' | 'hide'> = {}) => this.http.delete<void>(`/api/products/${id}`, { body: { bundles } });
  deleteImpact = (id: string) => this.http.get<DeleteImpact>(`/api/products/${id}/delete-impact`);
  restoreProduct = (id: string) => this.http.post<{ product: Product; notice: string | null }>(`/api/products/${id}/restore`, {});
  bulkProducts = (body: { ids: string[]; action: 'show' | 'hide' | 'category'; categoryId?: string | null }) => this.http.post<{ changed: number; failed: { id: string; error: string }[] }>('/api/products/bulk', body);
  /** Export of the current search: CSV (spreadsheets) or the full JSON catalogue, by the Accept header. */
  exportProducts(params: Record<string, string>, format: 'csv' | 'json') {
    const date = new Date().toISOString().slice(0, 10);
    return format === 'csv'
      ? this.downloadCsv('/api/products', `products-${date}.csv`, params)
      : this.download('/api/products', `catalogue-${date}.json`, 'application/vnd.openshop.catalogue+json', params);
  }

  // variant groups
  variantGroup = (id: string) => this.http.get<VariantGroupView>(`/api/variant-groups/${id}`);
  suggestVariants = (body: { productIds: string[]; differentiators?: Differentiator[]; groupId?: string }) => this.http.post<VariantSuggestion>('/api/variant-groups/suggest', body);
  createVariantGroup = (body: { name?: string; productIds: string[]; differentiators: Differentiator[]; makePublic?: boolean }) => this.http.post<VariantGroupView>('/api/variant-groups', body);
  updateVariantGroup = (id: string, body: { version: number; name?: string; differentiators?: Differentiator[]; add?: string[]; remove?: string[]; order?: string[]; makePublic?: boolean }) =>
    this.http.patch<VariantGroupView>(`/api/variant-groups/${id}`, body);
  addVariant = (id: string, body: { fromProductId: string; values: Record<string, string | number | boolean | null>; name?: string }) => this.http.post<Product>(`/api/variant-groups/${id}/variants`, body);
  dissolveVariantGroup = (id: string) => this.http.delete<void>(`/api/variant-groups/${id}`);

  // import
  imports = () => this.http.get<ImportJob[]>('/api/catalogue/imports');
  catalogueLimits = () => this.http.get<CatalogueLimits>('/api/catalogue/limits');
  uploadImport = (file: File) => this.http.post<ImportJob>('/api/catalogue/imports', file, {
    headers: { 'Content-Type': file.type && file.type !== 'application/octet-stream' ? file.type : /\.json$/i.test(file.name) ? 'application/json' : 'text/csv' },
    params: { filename: file.name },
  });
  importJob = (id: string) => this.http.get<ImportJob>(`/api/catalogue/imports/${id}`);
  configureImport = (id: string, body: { mapping?: Record<string, string>; options?: Partial<ImportOptions>; newProperties?: Record<string, { type: NewPropertyType }>; preset?: string | null; publish?: string[] }) =>
    this.http.put<ImportJob>(`/api/catalogue/imports/${id}`, body);
  previewImport = (id: string) => this.http.post<ImportJob>(`/api/catalogue/imports/${id}/preview`, {});
  importRows = (id: string, params: Record<string, string>) => this.http.get<Page<ImportRowView>>(`/api/catalogue/imports/${id}/rows`, { params });
  decideImport = (id: string, decisions: Record<string, 'restore' | 'new' | 'skip'>) => this.http.post<ImportJob>(`/api/catalogue/imports/${id}/decisions`, { decisions });
  commitImport = (id: string, previewAt: string, confirmHide = false) => this.http.post<ImportJob>(`/api/catalogue/imports/${id}/commit`, { previewAt, ...(confirmHide ? { confirmHide } : {}) });
  cancelImport = (id: string) => this.http.post<{ ok: boolean }>(`/api/catalogue/imports/${id}/cancel`, {});
  importReport = (id: string) => this.downloadCsv(`/api/catalogue/imports/${id}/rows`, `import-report-${id.slice(0, 8)}.csv`);

  // product properties
  attributes = () => this.http.get<AttributeDef[]>('/api/attributes');
  createAttribute = (a: AttributeInput) => this.http.post<AttributeDef>('/api/attributes', a);
  updateAttribute = (id: string, a: Partial<AttributeInput> & { version: number }) => this.http.patch<AttributeDef>(`/api/attributes/${id}`, a);
  deleteAttribute = (id: string, purge = false) => this.http.delete<void>(`/api/attributes/${id}`, { params: purge ? { purge: 'true' } : {} });
  upload = (file: File) => this.http.post<{ url: string }>('/api/uploads', file, { headers: { 'Content-Type': file.type } });
  categories = () => this.http.get<Category[]>('/api/categories');
  createCategory = (c: { name: string; slug: string }) => this.http.post<Category>('/api/categories', c);
  deleteCategory = (id: string) => this.http.delete<void>(`/api/categories/${id}`);
  orders = () => this.http.get<Order[]>('/api/orders');
  order = (id: string) => this.http.get<Order>(`/api/orders/${encodeURIComponent(id)}`);
  setOrderStatus = (id: string, status: string) => this.http.patch<Order>(`/api/orders/${id}`, { status });
  pages = () => this.http.get<PageSummary[]>('/api/pages');
  page = (id: string) => this.http.get<PageSummary>(`/api/pages/${id}`);
  createPage = (p: PageInput) => this.http.post<PageSummary>('/api/pages', p);
  patchPage = (id: string, p: { slug?: string; title?: string }) => this.http.patch<PageSummary>(`/api/pages/${id}`, p);
  deletePage = (id: string) => this.http.delete<void>(`/api/pages/${id}`);
  savePage = (id: string, p: PageInput) => this.http.put<PageSummary>(`/api/pages/${id}`, p);
  look = () => this.http.get<Look>('/api/look');
  saveLook = (theme: Partial<Theme>) => this.http.put<Look>('/api/look', { theme });
  themes = () => this.http.get<Themes>('/api/themes');
  previewTheme = (id: string | null, look: boolean) => this.http.post<{ path: string; url: string | null }>('/api/themes/preview', { id, look });
  useTheme = (body: { id?: string | null; look?: boolean; back?: boolean }) => this.http.put<Themes>('/api/themes/current', body);
  blocks = () => this.http.get<BlockInfo[]>('/api/blocks');
  setAddonSlots = (id: string, off: string[]) => this.http.put<AddonView>(this.addonUrl(id, '/slots'), { off });
  site = () => this.http.get<SiteStatus>('/api/site');
  publishSite = () => this.http.post<SiteStatus>('/api/site/publish', {});
  customers = () => this.http.get<Customer[]>('/api/customers');
  customer = (id: string) => this.http.get<CustomerDetail>(`/api/customers/${id}`);
  createCustomer = (c: { email: string; name: string; address?: string }) => this.http.post<Customer>('/api/customers', c);
  updateCustomer = (id: string, c: { name?: string; address?: string }) => this.http.patch<Customer>(`/api/customers/${id}`, c);
  deleteCustomer = (id: string) => this.http.delete<void>(`/api/customers/${id}`);
  customerLink = (id: string, purpose: 'activate' | 'reset') => this.http.post<AccountLink>(`/api/customers/${id}/links`, { purpose });
  signOutCustomer = (id: string) => this.http.post<Customer>(`/api/customers/${id}/sign-out`, {});
  personalCode = (discountId: string, customerId: string, prefix: string) => this.http.post<{ created: number; items: string[] }>(`/api/discounts/${discountId}/codes`, { generate: 1, ...(prefix ? { prefix } : {}), assignedCustomerId: customerId });

  // profiles
  profiles = () => this.http.get<Profile[]>('/api/discount-profiles');
  profile = (id: string) => this.http.get<Profile>(`/api/discount-profiles/${id}`);
  createProfile = (p: { name: string; publicLabel: string; description?: string }) => this.http.post<Profile>('/api/discount-profiles', p);
  updateProfile = (id: string, p: { name?: string; publicLabel?: string; description?: string; status?: string; version: number }) => this.http.patch<Profile>(`/api/discount-profiles/${id}`, p);
  deleteProfile = (id: string) => this.http.delete<void>(`/api/discount-profiles/${id}`);
  profileMembers = (id: string) => this.http.get<Page<ProfileMember>>(`/api/discount-profiles/${id}/members`);
  changeMembers = (id: string, body: { add?: { customerId: string; lastDay?: string | null }[]; remove?: string[] }) => this.http.post<Profile & { added: number; removed: number }>(`/api/discount-profiles/${id}/members`, body);

  // insights
  private period = (from: string, to: string, extra: Record<string, string> = {}) => ({ params: { from, to, ...extra } });
  summary = (from: string, to: string) => this.http.get<Summary>('/api/reports/summary', this.period(from, to));
  reportDays = (from: string, to: string) => this.http.get<Page<DayRow>>('/api/reports/discounts', this.period(from, to, { groupBy: 'day' }));
  reportOffers = (from: string, to: string) => this.http.get<Page<OfferRow>>('/api/reports/discounts', this.period(from, to, { groupBy: 'discount' }));
  reportCampaigns = (from: string, to: string) => this.http.get<Page<CampaignRow>>('/api/reports/discounts', this.period(from, to, { groupBy: 'campaign' }));
  reportChoices = (from: string, to: string) => this.http.get<Page<ChoiceRow>>('/api/reports/choices', this.period(from, to, { groupBy: 'code' }));
  reportChoiceDays = (from: string, to: string) => this.http.get<Page<ChoiceDay>>('/api/reports/choices', this.period(from, to, { groupBy: 'day' }));
  reportSaved = (from: string, to: string) => this.http.get<Page<SavedRow>>('/api/reports/saved-for-later', this.period(from, to));
  reportSearchMisses = (from: string, to: string) => this.http.get<Page<SearchMissRow>>('/api/reports/search-misses', this.period(from, to));

  // discounts
  discounts = () => this.http.get<DiscountView[]>('/api/discounts');
  discount = (id: string) => this.http.get<DiscountView>(`/api/discounts/${id}`);
  createDiscount = (d: DiscountInput) => this.http.post<DiscountView>('/api/discounts', d);
  updateDiscount = (id: string, d: Partial<DiscountInput> & { version: number }) => this.http.patch<DiscountView>(`/api/discounts/${id}`, d);
  discountAction = (id: string, action: 'pause' | 'resume' | 'archive' | 'duplicate') => this.http.post<DiscountView>(`/api/discounts/${id}/${action}`, {});
  deleteDiscount = (id: string) => this.http.delete<void>(`/api/discounts/${id}`);
  costs = () => this.http.get<Cost[]>('/api/costs');
  joinCost = (tag: string, joinedTo: string | null) => this.http.put<Cost[]>(`/api/costs/${tag}`, { joinedTo });
  offerGroups = () => this.http.get<OfferGroups>('/api/offer-groups');
  saveOfferGroup = (g: { id?: string; name: string; discountIds: string[]; version?: number }) => (g.id ? this.http.put<OfferGroups>(`/api/offer-groups/${g.id}`, { name: g.name, discountIds: g.discountIds, version: g.version }) : this.http.post<OfferGroups>('/api/offer-groups', { name: g.name, discountIds: g.discountIds }));
  deleteOfferGroup = (id: string) => this.http.delete<OfferGroups>(`/api/offer-groups/${id}`);
  codes = (id: string, skip = 0, limit = 50) => this.http.get<Page<VoucherCode>>(`/api/discounts/${id}/codes`, { params: { skip, limit } });
  addCode = (id: string, code: string) => this.http.post<{ created: number; items: string[] }>(`/api/discounts/${id}/codes`, { code });
  generateCodes = (id: string, generate: number, prefix: string) => this.http.post<{ created: number; items: string[] }>(`/api/discounts/${id}/codes`, prefix ? { generate, prefix } : { generate });
  deleteCode = (id: string, code: string) => this.http.delete<void>(`/api/discounts/${id}/codes/${encodeURIComponent(code)}`);
  redemptions = (id: string) => this.http.get<Page<Redemption>>(`/api/discounts/${id}/redemptions`);
  simulate = (body: SimulateInput) => this.http.post<SimulateResult>('/api/discounts/simulate', body);
  /** A record's history, newest first, one page at a time (`before` = the `next` cursor of the previous page). */
  audit = (entity: string, id: string, before?: string | null) => this.http.get<{ items: AuditEntry[]; next: string | null }>('/api/audit', { params: { entity, id, ...(before ? { before } : {}) } });
  /** Same URL as the JSON list; the Accept header asks for CSV. Returned as a file download. */
  downloadCsv(url: string, filename: string, params: Record<string, string> = {}) { return this.download(url, filename, 'text/csv', params); }
  /** Downloads a representation of `url` chosen by the Accept header (the token goes in the header, never the URL). */
  download(url: string, filename: string, accept: string, params: Record<string, string> = {}) {
    return this.http.get(url, { headers: { Accept: accept }, responseType: 'blob', params }).pipe(tap((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), UI.downloadUrlMs);
    }));
  }

  // addons (owner only)
  addons = () => this.http.get<AddonList>('/api/addons');
  reviewAddon = (source: AddonSource) => this.http.post<AddonReview>('/api/addons/review', source);
  installAddon = (source: AddonSource, accept: string[], fingerprint: string) => this.http.post<AddonView & Noticed>('/api/addons', { ...source, accept, fingerprint });
  addon = (id: string) => this.http.get<AddonView>(this.addonUrl(id));
  switchAddon = (id: string, on: boolean) => this.http.post<{ addon: AddonView } & Noticed>(this.addonUrl(id, on ? '/enable' : '/disable'), {});
  removeAddon = (id: string, eraseData: boolean) => this.http.delete<Noticed>(this.addonUrl(id), { params: eraseData ? { eraseData: 'true' } : {} });
  eraseAddonData = (id: string) => this.http.delete<void>(this.addonUrl(id, '/data'));
  database = () => this.http.get<DatabaseState>('/api/database');
  checkDatabase = (t: DatabaseTarget) => this.http.post<DatabaseCheck>('/api/database/check', t);
  moveDatabase = (t: DatabaseTarget & { replace?: boolean }) => this.http.post<DatabaseState>('/api/database/move', t);
  cancelDatabaseMove = () => this.http.post<DatabaseState>('/api/database/cancel', {});
  addonSettings = (id: string) => this.http.get<AddonSettings>(this.addonUrl(id, '/settings'));
  saveAddonSettings = (id: string, body: { values: Record<string, unknown>; secrets: Record<string, string | null>; version: number; skipCheck?: boolean }) => this.http.put<{ settings: AddonSettings; addon: AddonView } & Noticed>(this.addonUrl(id, '/settings'), body);
  addonLog = (id: string) => this.http.get<{ items: AddonLogLine[] }>(this.addonUrl(id, '/log'));
  addonEvents = (id: string) => this.http.get<AddonEvents>(this.addonUrl(id, '/events'));
  retryAddonEvents = (id: string) => this.http.post<{ retried: number }>(this.addonUrl(id, '/events/retry'), {});
  private addonUrl = (id: string, rest = '') => `/api/addons/${encodeURIComponent(id)}${rest}`;

  /** Pages of addons for the signed-in person. They change when addons do, so they are loaded again with the permissions. */
  addonPages = signal<AddonPageRef[]>([]); addonPagesLoaded = signal(false); addonButtons = signal<AddonButtonRef[]>([]); addonLists = signal<AddonListRef[]>([]);
  loadAddonPages() { if (this.token()) this.fetchAddonPages().subscribe({ error: () => undefined }); }
  private fetchAddonPages = () => this.http.get<{ views: AddonPageRef[]; buttons?: AddonButtonRef[]; lists?: AddonListRef[] }>('/api/addon-views').pipe(tap((r) => {
    // Every answer has newly signed addresses. An open page keeps its own, or it would load again while someone uses it.
    const now = Date.now(), kept = (v: AddonPageRef) => this.addonPages().find((o) => o.addon === v.addon && o.id === v.id && o.version === v.version && now - (o.at ?? 0) < UI.addonPageReuseMs);
    this.addonPages.set(r.views.map((v) => kept(v) ?? { ...v, at: now })); this.addonButtons.set(r.buttons ?? []); this.addonLists.set(r.lists ?? []); this.addonPagesLoaded.set(true);
  }));
  pressAddonButton = (addon: string, button: string, ids: string[]) => this.http.post<{ message: string | null }>(`/api/addon-buttons/${encodeURIComponent(addon)}/${encodeURIComponent(button)}`, { ids });
  /** Where to begin: the start page when there is something on it, otherwise the first screen this user may open. */
  home = (): Observable<string> => (this.addonPagesLoaded() ? of(null) : this.fetchAddonPages().pipe(catchError(() => of(null)))).pipe(map(() => (this.addonPages().some((p) => p.kind === 'card') ? '/start' : this.landing())));
  callAddon = (addon: string, view: string, action: string, input: unknown, recordId: string | null) => this.http.post<{ value: unknown }>(`/api/addon-views/${encodeURIComponent(addon)}/${encodeURIComponent(view)}/call`, { action, input, recordId });
  productAddonFields = () => this.http.get<AddonProductFields[]>('/api/product-addon-fields');

  // settings
  settings = () => this.http.get<Settings>('/api/settings');
  timezoneImpact = (tz: string) => this.http.get<{ timezone: string; offset: string; changes: ZoneChange[] }>('/api/settings/timezone-impact', { params: { tz } });
  settingsChoices = () => this.http.get<SettingsChoices>('/api/settings/choices');
  updateSettings = (s: { name?: string; currency?: string; timezone?: string; display?: Partial<Display>; checkout?: Partial<CheckoutSettings> }) => this.http.patch<Settings>('/api/settings', s).pipe(tap((r) => { if (r.currencySymbol) currency.set(r.currencySymbol); }));
}

const clean = (q: object) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Record<string, string>;
function read() { try { return localStorage.getItem(KEY); } catch { return null; } }
function write(v: string | null) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* storage unavailable */ } }
