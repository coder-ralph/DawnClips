/**
 * The pill next to "Overview". It reports only the services this page actually checks (the database counts and the R2
 * storage listing), and says so: "All monitored services operational" appears only when every one of those succeeded,
 * and never claims anything about the application as a whole. Anything else says what is wrong. Pure.
 */
export type CheckState = "ok" | "failed" | "unconfigured";
export type SystemStatus = {
  level: "operational" | "degraded" | "attention";
  label: string;
  /** What failed, for the tooltip. */
  issues: string[];
};

export function systemStatus(checks: { database: CheckState; storage: CheckState }): SystemStatus {
  const issues: string[] = [];
  if (checks.database === "failed") issues.push("Some database counts could not be read");
  if (checks.database === "unconfigured") issues.push("Supabase service access is not configured");
  if (checks.storage === "failed") issues.push("R2 storage could not be listed");
  if (checks.storage === "unconfigured") issues.push("R2 is not configured");

  if (checks.database !== "ok" || checks.storage === "failed") return { level: "degraded", label: "Degraded", issues };
  if (checks.storage === "unconfigured") return { level: "attention", label: "Storage not configured", issues };
  return { level: "operational", label: "All monitored services operational", issues };
}
