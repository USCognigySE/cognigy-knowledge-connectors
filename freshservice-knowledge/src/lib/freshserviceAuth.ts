export function normaliseFreshserviceBaseUrl(domain: string): string {
	const trimmed = (domain || "").trim().replace(/\/+$/, "");
	if (!trimmed) {
		throw new Error("Freshservice domain is required (e.g. \"acme\" or \"https://acme.freshservice.com\")");
	}
	// Bare subdomain (no dot, no scheme) -> *.freshservice.com
	if (!trimmed.includes(".") && !trimmed.includes(":") && !/^https?:\/\//i.test(trimmed)) {
		return `https://${trimmed}.freshservice.com`;
	}
	// Otherwise parse as URL and keep only the origin. Strips any path
	// (e.g. "https://acme.freshservice.com/support/home" pasted from the portal).
	const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
	try {
		const u = new URL(candidate);
		return `${u.protocol}//${u.host}`;
	} catch {
		throw new Error(`Freshservice domain is not a valid URL: "${trimmed}"`);
	}
}

export function buildAuthHeader(apiKey: string): string {
	const trimmed = (apiKey || "").trim();
	if (!trimmed) {
		throw new Error("Freshservice API key is required");
	}
	return "Basic " + Buffer.from(`${trimmed}:X`).toString("base64");
}
