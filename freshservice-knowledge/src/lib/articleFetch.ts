import { FreshserviceClient } from "./freshserviceClient";

/*
 * Freshservice Solutions API (api.freshservice.com), which differs from Freshdesk's:
 *   GET /api/v2/solutions/categories                      -> { categories: [...] }
 *   GET /api/v2/solutions/categories/{id}                 -> { category: {...} }
 *   GET /api/v2/solutions/folders?category_id={id}        -> { folders: [...] }
 *   GET /api/v2/solutions/folders/{id}                    -> { folder: {...} }
 *   GET /api/v2/solutions/folders/{id}/sub-folders        -> { folders: [...] }   (accounts with sub-folders)
 *   GET /api/v2/solutions/articles?folder_id={id}         -> { articles: [...] }  (includes description + description_text)
 *   GET /api/v2/solutions/articles/{id}                   -> { article: {...} }
 * Freshdesk returns bare arrays and nests folders/articles under the parent path instead.
 */

export interface FreshserviceCategory {
	id: number;
	name: string;
	description?: string;
}

export interface FreshserviceFolder {
	id: number;
	name: string;
	description?: string;
	category_id: number;
	/** Path of folder names when this is a sub-folder, e.g. "Okta / MFA". */
	path?: string;
}

export interface FreshserviceArticleRecord {
	id: number;
	title: string;
	description: string;
	description_text?: string;
	status: number;
	category_id: number;
	category_name: string;
	folder_id: number;
	folder_name: string;
	tags: string[];
	updated_at: string;
	url: string;
}

export interface FreshserviceFetchOptions {
	categoryIds: number[];
	folderIds: number[];
	includeDrafts: boolean;
	pageSize: number;
}

const MAX_SUBFOLDER_DEPTH = 5;
const SUBFOLDER_PATHS = ["sub-folders", "subfolders"];

/** Pulls the list out of a Freshservice wrapper ({ folders: [...] }); tolerates a bare array. */
export function unwrapList<T>(data: any, wrapperKey: string): T[] {
	if (Array.isArray(data)) return data as T[];
	if (data && Array.isArray(data[wrapperKey])) return data[wrapperKey] as T[];
	return [];
}

function unwrapItem<T>(data: any, wrapperKey: string): T | null {
	if (!data || typeof data !== "object") return null;
	if (data[wrapperKey] && typeof data[wrapperKey] === "object") return data[wrapperKey] as T;
	return typeof data.id === "number" ? (data as T) : null;
}

async function* paginate<T>(
	client: FreshserviceClient,
	path: string,
	wrapperKey: string,
	pageSize: number,
	params: Record<string, string | number> = {},
	optional = false
): AsyncGenerator<T, void, unknown> {
	let page = 1;
	while (true) {
		const query = { ...params, page, per_page: pageSize };
		const data = optional ? await client.getOptional(path, query) : await client.get(path, query);
		const batch = unwrapList<T>(data, wrapperKey);
		if (batch.length === 0) return;
		for (const item of batch) yield item;
		if (batch.length < pageSize) return;
		page += 1;
	}
}

/** Sub-folders, recursively. Accounts without sub-folder support return 404, which ends recursion quietly. */
async function* iterateSubfolders(
	client: FreshserviceClient,
	parent: FreshserviceFolder,
	options: FreshserviceFetchOptions,
	visited: Set<number>,
	depth: number
): AsyncGenerator<FreshserviceFolder, void, unknown> {
	if (depth > MAX_SUBFOLDER_DEPTH) return;
	for (const suffix of SUBFOLDER_PATHS) {
		let found = false;
		const children: FreshserviceFolder[] = [];
		for await (const raw of paginate<any>(
			client, `/api/v2/solutions/folders/${parent.id}/${suffix}`, "folders", options.pageSize, {}, true
		)) {
			found = true;
			if (!raw?.id || visited.has(Number(raw.id))) continue;
			children.push({
				id: Number(raw.id),
				name: String(raw.name ?? ""),
				description: raw.description,
				category_id: Number(raw.category_id ?? parent.category_id),
				path: `${parent.path ?? parent.name} / ${String(raw.name ?? "")}`
			});
		}
		for (const child of children) {
			visited.add(child.id);
			yield child;
			yield* iterateSubfolders(client, child, options, visited, depth + 1);
		}
		if (found) return;
	}
}

export async function* iterateFolders(
	client: FreshserviceClient,
	options: FreshserviceFetchOptions
): AsyncGenerator<{ category: FreshserviceCategory; folder: FreshserviceFolder }, void, unknown> {
	const categoryFilter = options.categoryIds.length > 0 ? new Set(options.categoryIds) : null;
	const visited = new Set<number>();

	// Fast path: explicit folder IDs. Fetch each folder (and its category for the name)
	// instead of walking every category in the tenant.
	if (options.folderIds.length > 0) {
		const categoryCache = new Map<number, FreshserviceCategory>();
		for (const folderId of options.folderIds) {
			if (visited.has(folderId)) continue;
			const rawFolder = unwrapItem<any>(await client.get(`/api/v2/solutions/folders/${folderId}`), "folder");
			if (!rawFolder?.id) continue;
			const categoryId = Number(rawFolder.category_id);
			if (categoryFilter && !categoryFilter.has(categoryId)) continue;

			let category = categoryCache.get(categoryId);
			if (!category) {
				const rawCategory = unwrapItem<any>(
					await client.getOptional(`/api/v2/solutions/categories/${categoryId}`), "category"
				);
				category = { id: categoryId, name: String(rawCategory?.name ?? `Category ${categoryId}`) };
				categoryCache.set(categoryId, category);
			}
			const folder: FreshserviceFolder = {
				id: Number(rawFolder.id),
				name: String(rawFolder.name ?? ""),
				description: rawFolder.description,
				category_id: categoryId
			};
			visited.add(folder.id);
			yield { category, folder };
			for await (const sub of iterateSubfolders(client, folder, options, visited, 1)) {
				yield { category, folder: sub };
			}
		}
		return;
	}

	for await (const rawCategory of paginate<any>(
		client, "/api/v2/solutions/categories", "categories", options.pageSize
	)) {
		const category: FreshserviceCategory = { id: Number(rawCategory?.id), name: String(rawCategory?.name ?? "") };
		if (!category.id) continue;
		if (categoryFilter && !categoryFilter.has(category.id)) continue;
		for await (const rawFolder of paginate<any>(
			client, "/api/v2/solutions/folders", "folders", options.pageSize, { category_id: category.id }
		)) {
			if (!rawFolder?.id || visited.has(Number(rawFolder.id))) continue;
			const folder: FreshserviceFolder = {
				id: Number(rawFolder.id),
				name: String(rawFolder.name ?? ""),
				description: rawFolder.description,
				category_id: category.id
			};
			visited.add(folder.id);
			yield { category, folder };
			for await (const sub of iterateSubfolders(client, folder, options, visited, 1)) {
				yield { category, folder: sub };
			}
		}
	}
}

export async function* iterateArticlesInFolder(
	client: FreshserviceClient,
	category: FreshserviceCategory,
	folder: FreshserviceFolder,
	options: FreshserviceFetchOptions
): AsyncGenerator<FreshserviceArticleRecord, void, unknown> {
	for await (const listed of paginate<any>(
		client, "/api/v2/solutions/articles", "articles", options.pageSize, { folder_id: folder.id }
	)) {
		const status = Number(listed?.status);
		if (!options.includeDrafts && status !== 2) continue;
		if (!listed?.id) continue;

		let raw = listed;
		const hasBody = (typeof raw.description === "string" && raw.description.trim())
			|| (typeof raw.description_text === "string" && raw.description_text.trim());
		if (!hasBody) {
			// Some list responses omit the body; fetch the single article once.
			const full = unwrapItem<any>(await client.getOptional(`/api/v2/solutions/articles/${raw.id}`), "article");
			if (full) raw = { ...raw, ...full };
		}

		const id = Number(raw.id);
		yield {
			id,
			title: String(raw.title ?? ""),
			description: typeof raw.description === "string" ? raw.description : "",
			description_text: typeof raw.description_text === "string" ? raw.description_text : undefined,
			status,
			category_id: category.id,
			category_name: category.name,
			folder_id: folder.id,
			folder_name: folder.path ?? folder.name,
			tags: Array.isArray(raw.tags) ? raw.tags.map((t: any) => String(t)) : [],
			updated_at: typeof raw.updated_at === "string" ? raw.updated_at : "",
			url: `${client.baseUrl}/support/solutions/articles/${id}`
		};
	}
}
