import axios, { AxiosInstance, AxiosRequestConfig } from "axios";
import { normaliseFreshserviceBaseUrl, buildAuthHeader } from "./freshserviceAuth";

// Kept well under the Cognigy extension execution limits: 15 s per request, at most 3 retries,
// backoff capped at 10 s (upstream used 60 s / 5 retries / 30 s).
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRIES = 3;
const MAX_BACKOFF_MS = 10000;

export class FreshserviceRequestError extends Error {
	constructor(message: string, public readonly status: number | undefined) {
		super(message);
	}
}

export class FreshserviceClient {
	private http: AxiosInstance;
	readonly baseUrl: string;

	constructor(domain: string, apiKey: string) {
		this.baseUrl = normaliseFreshserviceBaseUrl(domain);
		this.http = axios.create({
			baseURL: this.baseUrl,
			headers: {
				Authorization: buildAuthHeader(apiKey),
				Accept: "application/json",
				"Content-Type": "application/json"
			},
			timeout: REQUEST_TIMEOUT_MS
		});
	}

	async get<T = any>(url: string, params?: Record<string, string | number | undefined>): Promise<T> {
		const cleanedParams = params
			? Object.fromEntries(
				Object.entries(params).filter(([, v]) => v !== undefined && v !== "")
			  )
			: undefined;
		return this.request<T>({ method: "GET", url, params: cleanedParams });
	}

	/** Like get(), but returns null on 404 (or 400 for endpoints an account does not support). */
	async getOptional<T = any>(url: string, params?: Record<string, string | number | undefined>): Promise<T | null> {
		try {
			return await this.get<T>(url, params);
		} catch (err: any) {
			if (err instanceof FreshserviceRequestError && (err.status === 404 || err.status === 400)) return null;
			throw err;
		}
	}

	private async request<T>(config: AxiosRequestConfig, attempt = 0): Promise<T> {
		try {
			const res = await this.http.request<T>(config);
			return res.data;
		} catch (err: any) {
			const status: number | undefined = err?.response?.status;
			const retryable = status === 429 || status === 503 || status === 504;
			if (retryable && attempt < MAX_RETRIES) {
				const retryAfter = Number(err.response?.headers?.["retry-after"]);
				const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
					? Math.min(retryAfter * 1000, MAX_BACKOFF_MS)
					: Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
				await sleep(delayMs);
				return this.request<T>(config, attempt + 1);
			}
			const path = (config.url ?? "").startsWith("/") ? config.url : `/${config.url ?? ""}`;
			const url = `${config.method ?? "GET"} ${this.baseUrl}${path}`;
			const body = err?.response?.data;
			const bodySnippet = body
				? ` body=${typeof body === "string" ? body.slice(0, 500) : JSON.stringify(body).slice(0, 500)}`
				: "";
			const hint = status === 403
				? " (Freshservice returns 403 access_denied for a wrong or revoked key, a key whose agent lacks the permission, and IP-restricted accounts alike. Test the key with curl -u KEY:X https://<domain>/api/v2/agents/me from a network the account allows.)"
				: "";
			throw new FreshserviceRequestError(
				`Freshservice request failed [${url}] status=${status ?? "n/a"}${bodySnippet}: ${err?.message ?? err}${hint}`,
				status
			);
		}
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
