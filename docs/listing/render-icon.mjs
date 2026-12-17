/* global process */
// P10.1 — render docs/listing/icon.svg to a 1200×1200 PNG with headless Edge or Chrome
// (no npm dependency). Usage: node docs/listing/render-icon.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const svg = path.join(dir, "icon.svg");
const out = path.join(dir, "icon-1200.png");
const html = path.join(dir, ".icon-render.html");

// Chrome first: on the dev PC headless Edge exits without writing the screenshot.
const browsers = [
	"C:/Program Files/Google/Chrome/Application/chrome.exe",
	"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
	"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
];
const browser = browsers.find((b) => fs.existsSync(b));
if (!browser) {
	console.error("No Edge or Chrome found.");
	process.exit(1);
}

// Own throwaway profile: otherwise an already-open Edge/Chrome swallows the headless call.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "icon-render-"));
fs.writeFileSync(
	html,
	`<!doctype html><html><body style="margin:0;overflow:hidden">${fs.readFileSync(svg, "utf8")}</body></html>`,
);
try {
	execFileSync(browser, [
		"--headless=new",
		`--user-data-dir=${profile}`,
		"--no-first-run",
		"--disable-gpu",
		"--hide-scrollbars",
		"--force-device-scale-factor=1",
		"--window-size=1200,1200",
		`--screenshot=${out}`,
		`file:///${html.replace(/\\/g, "/")}`,
	], { stdio: "ignore", timeout: 60_000 });
} finally {
	fs.rmSync(html, { force: true });
	fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

if (!fs.existsSync(out)) {
	console.error(`The browser wrote no screenshot (${browser}).`);
	process.exit(1);
}
// Check the PNG header: width/height are big-endian at bytes 16–23.
const png = fs.readFileSync(out);
const width = png.readUInt32BE(16);
const height = png.readUInt32BE(20);
console.log(`${path.relative(process.cwd(), out)}: ${width}×${height}, ${Math.round(png.length / 1024)} KB`);
if (width !== 1200 || height !== 1200) {
	console.error("Expected 1200×1200.");
	process.exit(1);
}
