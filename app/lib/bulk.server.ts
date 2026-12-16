/**
 * Shopify Bulk Operations (P8.1): run one GraphQL query over a whole store
 * without paging. Shopify runs it in the background and returns a JSONL file
 * (one JSON object per line). Nested connection items come on their own line
 * after their parent, with `__parentId`.
 *
 * Laravel analogy: like dispatching an export job and downloading the CSV when
 * it's done, instead of looping `->paginate()` yourself.
 *
 * Requirements (see PLAN.md decision log):
 * - "Bulk queries" must be enabled for the app in the Dev Dashboard, which
 *   needs an IP allowlist (the server's fixed IP). Shopify turns it off again
 *   after 60 days without a bulk query, so callers must be ready to fall back
 *   to paged requests (BulkError).
 * - Only from the backend (not Direct API access from the browser).
 */

import { run, type AdminGraphql } from "./deadStock.server";

const RUN_MUTATION = `#graphql
  mutation BulkRun($query: String!) {
    bulkOperationRunQuery(query: $query, groupObjects: false) {
      bulkOperation { id status }
      userErrors { field message code }
    }
  }`;

const STATUS_QUERY = `#graphql
  query BulkStatus($id: ID!) {
    bulkOperation(id: $id) { id status errorCode objectCount url partialDataUrl }
  }`;

const CANCEL_MUTATION = `#graphql
  mutation BulkCancel($id: ID!) { bulkOperationCancel(id: $id) { userErrors { message } } }`;

export class BulkError extends Error {
	constructor(message: string, readonly code: string) {
		super(message);
		this.name = "BulkError";
	}
}

export type BulkLine = Record<string, unknown> & { id?: string; __parentId?: string };
export type FetchFile = (url: string) => Promise<Response>;

export interface BulkOptions {
	/** Delay between status checks; grows to 4× this for long runs. */
	pollMs?: number;
	/** Give up (and cancel the operation) after this long. */
	timeoutMs?: number;
	/** Replaceable in tests. */
	fetchFile?: FetchFile;
	sleep?: (ms: number) => Promise<void>;
	/** Called on every status check with the records Shopify has written so far (progress, P8.2). */
	onStatus?: (objects: number) => void;
}

type Status = {
	id: string;
	status: "CREATED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED" | "CANCELING" | "EXPIRED";
	errorCode: string | null;
	objectCount: string;
	url: string | null;
	partialDataUrl: string | null;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run `query` as a bulk operation and call `onLine` for every JSONL line, in
 * file order (parents before their children). Throws BulkError when Shopify
 * refuses, the operation fails, or it takes longer than `timeoutMs`.
 * Returns the number of lines read.
 */
export async function runBulkQuery(
	graphql: AdminGraphql,
	query: string,
	onLine: (line: BulkLine) => void,
	options: BulkOptions = {},
): Promise<number> {
	const pollMs = options.pollMs ?? 2000;
	const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
	const sleep = options.sleep ?? defaultSleep;
	const fetchFile = options.fetchFile ?? ((url: string) => fetch(url));

	type RunData = {
		bulkOperationRunQuery: {
			bulkOperation: { id: string; status: string } | null;
			userErrors: { field: string[] | null; message: string; code: string | null }[];
		} | null;
	};
	// Read the raw response: a refusal comes as `data: { bulkOperationRunQuery: null }`
	// plus `errors` (e.g. ACCESS_DENIED when bulk queries aren't enabled), which `run` would hide.
	let started: { data?: RunData | null; errors?: { message?: string; extensions?: { code?: string } }[] };
	try {
		started = await (await graphql(RUN_MUTATION, { variables: { query } })).json();
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		throw new BulkError(message, /ACCESS_DENIED/.test(message) ? "ACCESS_DENIED" : "START_FAILED");
	}
	if (started.errors?.length) {
		const message = started.errors.map((e) => e.message ?? "").join("; ");
		const code = started.errors.find((e) => e.extensions?.code)?.extensions?.code;
		throw new BulkError(message, code ?? (/access denied/i.test(message) ? "ACCESS_DENIED" : "START_FAILED"));
	}
	const result = started.data?.bulkOperationRunQuery;
	const errors = result?.userErrors ?? [];
	if (errors.length || !result?.bulkOperation) {
		const message = errors.map((e) => e.message).join("; ") || "No bulk operation returned";
		throw new BulkError(message, errors[0]?.code ?? "START_FAILED");
	}

	const id = result.bulkOperation.id;
	const startedAt = Date.now();
	let status: Status | null = null;
	for (let attempt = 0; ; attempt++) {
		const data = await run<{ bulkOperation: Status | null }>(graphql, STATUS_QUERY, { id });
		status = data.bulkOperation;
		if (!status) throw new BulkError(`Bulk operation ${id} not found`, "NOT_FOUND");
		options.onStatus?.(Number(status.objectCount) || 0);
		if (status.status === "COMPLETED") break;
		if (["FAILED", "CANCELED", "CANCELING", "EXPIRED"].includes(status.status)) {
			throw new BulkError(`Bulk operation ${status.status.toLowerCase()}${status.errorCode ? ` (${status.errorCode})` : ""}`, status.errorCode ?? status.status);
		}
		if (Date.now() - startedAt > timeoutMs) {
			await run(graphql, CANCEL_MUTATION, { id }).catch(() => undefined);
			throw new BulkError(`Bulk operation took longer than ${Math.round(timeoutMs / 1000)}s`, "TIMEOUT");
		}
		// Quick checks first (small stores finish in seconds), then slower.
		await sleep(attempt < 5 ? pollMs : pollMs * 4);
	}

	// No objects matched: Shopify returns no file.
	if (!status.url) return 0;
	const res = await fetchFile(status.url);
	if (!res.ok || !res.body) throw new BulkError(`Bulk result download failed: HTTP ${res.status}`, "DOWNLOAD_FAILED");
	return readJsonLines(res.body, onLine);
}

/** Stream a JSONL body line by line, so a large file never sits in memory as one string. */
export async function readJsonLines(body: ReadableStream<Uint8Array>, onLine: (line: BulkLine) => void): Promise<number> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let count = 0;
	const emit = (text: string) => {
		const trimmed = text.trim();
		if (!trimmed) return;
		onLine(JSON.parse(trimmed) as BulkLine);
		count++;
	};
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		let nl: number;
		while ((nl = buffer.indexOf("\n")) >= 0) {
			emit(buffer.slice(0, nl));
			buffer = buffer.slice(nl + 1);
		}
	}
	emit(buffer + decoder.decode());
	return count;
}
