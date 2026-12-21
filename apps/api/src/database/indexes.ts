// What the shop looks things up and sorts by, where there can be many. Made when the server starts and when the shop
// moves to another database. (Addons have their own, see addons/storage.ts.)
import type { DataStore, IndexSpec } from "@openshop/db";

const by = (...fields: string[]): IndexSpec => ({ fields });
const INDEXES: Record<string, IndexSpec[]> = {
  orders: [by("createdAt"), by("customerId", "createdAt"), by("customer.email", "createdAt")],
  customers: [by("email")],
  voucher_codes: [by("discountId"), by("assignedCustomerId")],
  redemptions: [by("orderId"), by("discountId", "at")],
  profile_members: [by("customerId"), by("profileId")],
  account_links: [by("tokenHash")],
  users: [by("email")], staff_memberships: [by("userId")], staff_links: [by("tokenHash")],
  // The history of one record, and a person's activity, newest first. (Ids of the activity log begin with the time.)
  audit_log: [by("entity", "entityId", "at", "id")], activity: [by("userId", "id")],
  import_rows: [by("jobId", "rowNo")],
  addon_deliveries: [by("addonId", "state", "nextAt")], addon_log: [by("addonId", "id")],
};
export async function shopIndexes(store: DataStore): Promise<void> {
  for (const [collection, specs] of Object.entries(INDEXES)) await store.setIndexes(collection, "core", specs);
}
