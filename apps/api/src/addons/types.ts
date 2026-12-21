import type { Doc } from "@openshop/db";
import type { AddonManifest, Capability, ChargeOption, EventType, Field, FieldIssue, Issue, Risk, Values } from "@openshop/addons";
import type { NpmConfig } from "./dependencies.ts";
import type { NetworkOptions } from "./network.ts";
import type { SecretsConfig } from "./secrets.ts";

/** How addons are handled on this server. Set by whoever runs it (environment); never from the backoffice. */
export interface AddonConfig {
  /** Where addons live: one folder per addon, named after its id. */
  dir: string;
  /** For people writing addons: edited files don't stop an addon, and its folder may be a link or a git checkout. */
  developerMode: boolean;
  npm: NpmConfig;
  secrets: SecretsConfig;
  /** Only for tests: how addresses are looked up and which may be contacted. */
  network?: NetworkOptions;
}

export interface AcceptedRisk extends Risk { version: string; at: string; by: string }
export interface Dependency { name: string; version: string }
/** An installed addon. id = the manifest's id. A folder without a record does nothing. */
export interface Addon extends Doc {
  manifest: AddonManifest;
  /** What was installed: of the addon's own files, and of its npm dependencies. Anything else on disk isn't run. */
  fingerprint: string; dependenciesFingerprint: string | null;
  files: number; bytes: number;
  dependencies: Dependency[];
  /** zip: OpenShop wrote the folder, and removes it. folder: someone put it there, and OpenShop never deletes it. */
  source: "zip" | "folder";
  acceptedRisks: AcceptedRisk[];
  installedAt: string; installedBy: string; updatedAt: string; updatedBy: string;
  /** Whether the owner wants it on. Missing on addons installed before OpenShop could run them: off. */
  enabled?: boolean;
  /** The settings file as fields, read when the addon was installed. */
  settings?: Field[];
  /** The version whose onInstall or onUpgrade has run. */
  setUp?: string | null;
  /** onEnable has run since it was last turned on. */
  active?: boolean;
  /** It crashed again and again, and stays off until the owner starts it. */
  halted?: { at: string; reason: string } | null;
  /** What its charges can be, as the addon said with its current settings. Missing: as the manifest says. */
  chargeOptions?: Record<string, ChargeOption[]>;
  /** Places in the shop and in the backoffice where nothing of it appears, because the owner turned them off. */
  slotsOff?: string[];
  /** Counts how often it said that its checkout changed: answers from before don't count any more. */
  checkoutVersion?: number;
  /** An upgrade is running its hooks: nothing else of this addon runs until then. */
  pausedUntil?: string | null;
  version: number;
}
/** Whether an addon's files may run, and whether it does. `waiting`: required settings are missing. */
export type AddonStatus = "on" | "off" | "waiting" | "halted" | "changed" | "missing" | "incompatible" | "installed";

/** Settings, and what is needed to erase the addon's data. Stays when an addon is removed without erasing its data. */
export interface AddonState extends Doc {
  name: string;
  values: Values;
  /** Encrypted, see secrets.ts. */
  secrets: Record<string, { sealed: string; at: string }>;
  /** Every table and field any installed version has declared. */
  storage: AddonManifest["storage"] | null;
  /** Set while the addon isn't installed: when it was removed, and the version its data is from. */
  removed: { at: string; version: string } | null;
  version: number; updatedAt: string;
}
/** One event for one addon. */
export interface AddonDelivery extends Doc {
  addonId: string; eventId: string; type: EventType; data: Record<string, unknown>; at: string;
  state: "pending" | "done" | "failed"; attempts: number;
  /** When to try (again). Moved ahead while an attempt runs, so a server that dies gives it back. */
  nextAt: string; error: string | null; doneAt: string | null;
}
export interface AddonLogEntry extends Doc { addonId: string; at: string; level: "info" | "warn" | "error"; source: "addon" | "openshop"; message: string }

export type AddonSource = { zip: Buffer } | { folder: string };
export interface Review {
  manifest: AddonManifest; fingerprint: string; files: number; bytes: number;
  action: "install" | "upgrade" | "downgrade" | "replace" | "unchanged";
  installedVersion: string | null;
  capabilities: (Capability & { isNew: boolean })[];
  /** What still needs the owner's acceptance (anything accepted for an earlier version isn't asked again). */
  risks: Risk[];
  dependencies: Dependency[];
  /** Worth knowing, nothing to accept. */
  notes: string[];
}

/** A problem the person installing can act on. `issues`: what the addon's developer has to fix. */
export class AddonError extends Error {
  status: number; code: string; issues: Issue[]; risks?: Risk[]; fields?: FieldIssue[];
  constructor(message: string, code: string, status = 400, issues: Issue[] = []) { super(message); this.code = code; this.status = status; this.issues = issues; }
}

/** An answer to an addon's own request ("that isn't declared"): its code gets the message and the code. */
export const refuse = (message: string, code: string) => Object.assign(new Error(message), { code });
