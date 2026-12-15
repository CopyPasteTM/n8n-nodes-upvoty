import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

const DEFAULT_API_BASE_URL = 'https://api.upvotyfeedback.com';
const BASE_PATH = '/v1';

/** How many times one request is sent again after a 429 RATE_LIMITED. */
const MAX_RATE_LIMIT_RETRIES = 3;
/** The longest Retry-After the node will sleep through; a longer one fails the step instead. */
const MAX_RATE_LIMIT_WAIT_SECONDS = 60;
/**
 * Waits used when the 429 reaches the node without its headers (older n8n versions drop the
 * original response when they wrap it). Together they outlast the API's one-minute window.
 */
const FALLBACK_WAITS_SECONDS = [10, 20, 30];

export async function upvotyOAuth2ApiRequest(
	this: IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const credentials = await this.getCredentials('upvotyOAuth2Api');
	const baseUrl = (credentials.apiBaseUrl as string) || DEFAULT_API_BASE_URL;

	const options: IHttpRequestOptions = {
		method,
		url: `${baseUrl}${BASE_PATH}${endpoint}`,
		qs: qs ?? {},
		json: true,
	};

	if (body && Object.keys(body).length > 0) {
		options.body = body;
	}

	for (let attempt = 0; ; attempt++) {
		try {
			return await this.helpers.httpRequestWithAuthentication.call(
				this,
				'upvotyOAuth2Api',
				options,
			) as IDataObject;
		} catch (error) {
			const failure = readHttpFailure(error);
			if (failure?.status !== 429) {
				throw new NodeApiError(this.getNode(), error as JsonObject, {
					message: extractErrorMessage(error),
				});
			}

			const code = failure.body?.error?.code;
			const retryAfter = readRetryAfterSeconds(failure.headers);

			// The monthly quota only frees up when the month turns: retrying is pointless.
			if (code === 'QUOTA_EXCEEDED') {
				const resetsAt = retryAfter !== undefined
					? new Date(Date.now() + retryAfter * 1000).toISOString()
					: undefined;
				throw new NodeApiError(this.getNode(), (failure.body ?? {}) as JsonObject, {
					httpCode: '429',
					message: 'Upvoty API monthly quota used up',
					description: resetsAt
						? `This integration has used its monthly Upvoty API quota. It resets at ${resetsAt}.`
						: 'This integration has used its monthly Upvoty API quota. It resets at the start of next month.',
				});
			}

			// RATE_LIMITED (or a 429 without a code): wait for the window to reopen, then send it again.
			const wait = retryAfter ?? FALLBACK_WAITS_SECONDS[attempt] ?? 30;
			if (attempt < MAX_RATE_LIMIT_RETRIES && wait <= MAX_RATE_LIMIT_WAIT_SECONDS) {
				await sleep(wait * 1000);
				continue;
			}

			throw new NodeApiError(this.getNode(), (failure.body ?? {}) as JsonObject, {
				httpCode: '429',
				message: 'Upvoty API rate limit reached',
				description: `Upvoty still refused the request after ${attempt + 1} tries. Spread the workflow's calls out over more time, or try again in ${wait} seconds.`,
			});
		}
	}
}

interface UpvotyHttpFailure {
	status?: number;
	headers?: Record<string, unknown>;
	body?: { error?: { code?: string; message?: string } };
}

/**
 * Find the HTTP response inside whatever n8n threw. The helper can throw the raw AxiosError or
 * wrap it (NodeApiError keeps it as `cause`; the request library put it under `response`), so
 * walk the known places instead of trusting one shape.
 */
function readHttpFailure(error: unknown): UpvotyHttpFailure | undefined {
	const seen = new Set<unknown>();
	const queue: unknown[] = [error];
	while (queue.length > 0) {
		const candidate = queue.shift() as Record<string, unknown> | undefined;
		if (!candidate || typeof candidate !== 'object' || seen.has(candidate)) continue;
		seen.add(candidate);

		const response = candidate.response as Record<string, unknown> | undefined;
		if (response && typeof response === 'object') {
			const status = Number(response.status ?? response.statusCode);
			if (Number.isFinite(status)) {
				return {
					status,
					headers: (response.headers ?? {}) as Record<string, unknown>,
					body: (response.data ?? response.body) as UpvotyHttpFailure['body'],
				};
			}
		}

		queue.push(candidate.cause, candidate.errorResponse, candidate.reason);
	}

	// Older n8n wraps the response in a NodeApiError and keeps only its status and body.
	const wrapped = error as { httpCode?: string | null; context?: { data?: unknown } } | undefined;
	if (wrapped?.httpCode) {
		return {
			status: Number(wrapped.httpCode),
			body: wrapped.context?.data as UpvotyHttpFailure['body'],
		};
	}
	return undefined;
}

/** Retry-After in whole seconds, from either delta-seconds or an HTTP date. */
function readRetryAfterSeconds(headers: Record<string, unknown> | undefined): number | undefined {
	if (!headers) return undefined;
	const getter = (headers as { get?: (name: string) => unknown }).get;
	const raw = typeof getter === 'function'
		? getter.call(headers, 'retry-after')
		: headers['retry-after'] ?? headers['Retry-After'];
	if (raw === undefined || raw === null || raw === '') return undefined;

	const seconds = Number(raw);
	if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds));

	const date = Date.parse(String(raw));
	if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
	return undefined;
}

/**
 * Walk every page of a list endpoint and return all rows.
 * Auto-detects whether the endpoint uses offset or cursor pagination from the response meta —
 * `meta.lastPage` means offset, `meta.hasMore`/`meta.cursor` means cursor. Callers don't need to
 * know which shape an endpoint uses.
 */
export async function upvotyOAuth2ApiRequestAllItems(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: string,
	qs?: IDataObject,
): Promise<IDataObject[]> {
	const allItems: IDataObject[] = [];
	const perPage = 100;

	qs = qs ?? {};

	let page = 1;
	let cursor: string | null = null;
	let mode: 'unknown' | 'offset' | 'cursor' = 'unknown';
	let hasMore = true;

	while (hasMore) {
		if (mode === 'cursor') {
			qs['pagination[limit]'] = perPage;
			if (cursor) qs['pagination[cursor]'] = cursor;
			else delete qs['pagination[cursor]'];
		} else {
			qs['pagination[page]'] = page;
			qs['pagination[perPage]'] = perPage;
		}

		const response = await upvotyOAuth2ApiRequest.call(this, method, endpoint, undefined, qs);

		const items = (response?.data as IDataObject[]) ?? [];
		allItems.push(...items);

		const meta = response?.meta as IDataObject | undefined;

		if (mode === 'unknown') {
			if (meta && meta.lastPage !== undefined) mode = 'offset';
			else if (meta && (meta.hasMore !== undefined || meta.cursor !== undefined)) mode = 'cursor';
			else { hasMore = false; continue; }
		}

		if (mode === 'offset') {
			if (!meta || page >= (meta.lastPage as number)) hasMore = false;
			else page++;
		} else {
			if (!meta || !meta.hasMore || !meta.cursor) hasMore = false;
			else cursor = meta.cursor as string;
		}
	}

	return allItems;
}

const SIMPLIFY_FIELDS: Record<string, string[]> = {
	feedback: ['id', 'title', 'content', 'internal_doc', 'status', 'category', 'priority', 'votes_count', 'email', 'private', 'archived', 'created_at', 'updated_at'],
	changelog: ['id', 'title', 'content', 'published', 'created_at', 'updated_at'],
	roadmap: ['id', 'title', 'content', 'status', 'votes_count', 'created_at', 'updated_at'],
	user: ['id', 'name', 'email', 'avatar', 'role', 'created_at', 'updated_at'],
};

export function simplifyResponse(resource: string, data: IDataObject): IDataObject {
	const fields = SIMPLIFY_FIELDS[resource];
	if (!fields || typeof data !== 'object' || data === null) return data;

	const simplified: IDataObject = {};
	for (const field of fields) {
		if (data[field] !== undefined) {
			simplified[field] = data[field];
		}
	}
	return simplified;
}

function extractErrorMessage(error: unknown): string {
	const err = error as Record<string, Record<string, Record<string, Record<string, string>>>>;
	// Upvoty error format: { error: { code, message, reason?, fields? } }
	if (err?.response?.body?.error?.message) {
		return err.response.body.error.message;
	}

	if (err?.response?.body?.error?.reason) {
		return err.response.body.error.reason;
	}

	if ((error as Error)?.message) {
		return (error as Error).message;
	}

	return 'An unknown error occurred';
}
