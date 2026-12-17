import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Shared guard for the `/internal/*` routes (called by cron on the server, never by browsers;
 * Nginx also blocks `/internal/` from outside). `Authorization: Bearer <CRON_SECRET>`.
 */
export const MIN_SECRET_LENGTH = 32;

/** null = CRON_SECRET not configured (or too short); otherwise whether the header matches. */
export function cronAuthorized(request: Request): boolean | null {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < MIN_SECRET_LENGTH) return null; // not configured
  const header = request.headers.get("Authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  // Hash both so lengths match, then compare in constant time.
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The standard refusals, or null when the request may proceed. */
export function refuseUnlessCron(request: Request): Response | null {
  if (request.method !== "POST") return json(405, { error: "Use POST" });
  const auth = cronAuthorized(request);
  if (auth === null) return json(503, { error: `CRON_SECRET is not set (min. ${MIN_SECRET_LENGTH} characters)` });
  if (!auth) return json(401, { error: "Unauthorized" });
  return null;
}
