export function multiTenantEnabled(env: Record<string, string | undefined> = process.env) {
  return env.CK_MULTI_TENANT_ENABLED === "true";
}
// Existing single-company installations keep their existing SQL until enabled.
export function activeMemberships() {
  return multiTenantEnabled() ? "active_company_memberships" : "memberships";
}
export const companyCookie = "ck-company";
export const companyHeader = "x-ck-company";
