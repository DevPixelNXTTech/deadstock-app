/* global process */
// P9.3 — check the production .env before a deploy. Prints problems, never the values.
//   node deploy/check-env.mjs [path/to/.env]     exit 0 = ok, 1 = problems
import fs from "node:fs";
import { parseEnv } from "node:util";

const file = process.argv[2] ?? ".env";
if (!fs.existsSync(file)) {
	console.error(`${file} not found. Copy deploy/env.production.example and fill it in.`);
	process.exit(1);
}
const env = parseEnv(fs.readFileSync(file, "utf8"));
// The scopes the app asks for at install; .env must match or sessions get re-authorized in a loop.
const toml = fs.readFileSync(new URL("../shopify.app.toml", import.meta.url), "utf8");
const tomlScopes = toml.match(/^scopes\s*=\s*"([^"]*)"/m)?.[1] ?? "";
const problems = [];
const warnings = [];
const need = (key, test, hint) => {
	const value = env[key] ?? "";
	if (!value) problems.push(`${key} is empty`);
	else if (test && !test(value)) problems.push(`${key}: ${hint}`);
};

need("NODE_ENV", (v) => v === "production", 'must be "production"');
need("DATABASE_URL", (v) => /^mysql:\/\/[^:]+:[^@]+@(127\.0\.0\.1|localhost)(:\d+)?\/\w+/.test(v), "expected mysql://user:password@127.0.0.1:3306/db (DB on this machine)");
need("SHOPIFY_API_KEY");
need("SHOPIFY_API_SECRET", (v) => v.length >= 20, "looks too short");
need("SHOPIFY_APP_URL", (v) => /^https:\/\/[^/]+$/.test(v), "https://<domain> without a trailing slash");
need("SCOPES", (v) => v === tomlScopes, `must equal shopify.app.toml scopes ("${tomlScopes}")`);
need("CRON_SECRET", (v) => v.length >= 32, "at least 32 characters (openssl rand -hex 32)");
need("SMTP_URL", (v) => /^smtps?:\/\//.test(v), "smtp:// or smtps:// URL");
need("EMAIL_FROM", (v) => /<[^@\s]+@[^>\s]+>|^[^@\s]+@\S+$/.test(v), "an address, e.g. Name <reports@domain>");
need("ALERT_EMAIL", (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "the developer's address for error emails (P9.5)");
if (env.HEARTBEAT_DAILY_SCAN_URL && !/^https:\/\//.test(env.HEARTBEAT_DAILY_SCAN_URL)) problems.push("HEARTBEAT_DAILY_SCAN_URL: https URL");
if (!env.HEARTBEAT_DAILY_SCAN_URL) warnings.push("HEARTBEAT_DAILY_SCAN_URL is empty: nobody notices if the daily scan stops running");
need("SUPPORT_EMAIL", (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) && !v.endsWith("@example.com"), "a real address");

if (/example\.(com|test)/.test(env.SHOPIFY_APP_URL ?? "")) problems.push("SHOPIFY_APP_URL still uses an example domain");
if ("PORT" in env || "HOST" in env) warnings.push("PORT/HOST are set by ecosystem.config.cjs; remove them from .env");

if (process.platform !== "win32") {
	const mode = fs.statSync(file).mode & 0o777;
	if (mode & 0o077) problems.push(`${file} is readable by others (mode ${mode.toString(8)}); run: chmod 600 ${file}`);
}

for (const w of warnings) console.warn(`warning: ${w}`);
if (problems.length) {
	console.error(`${file}: ${problems.length} problem(s)`);
	for (const p of problems) console.error(`  - ${p}`);
	process.exit(1);
}
console.log(`${file}: ok`);
