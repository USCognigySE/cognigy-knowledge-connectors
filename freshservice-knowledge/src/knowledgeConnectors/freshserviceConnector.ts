import { createHash } from "crypto";
import { createKnowledgeConnector } from "@cognigy/extension-tools";
import type { FreshserviceConnection } from "../connections/freshserviceConnection";
import { FreshserviceClient } from "../lib/freshserviceClient";
import {
	iterateFolders,
	iterateArticlesInFolder,
	FreshserviceArticleRecord,
	FreshserviceCategory,
	FreshserviceFolder,
	FreshserviceFetchOptions
} from "../lib/articleFetch";
import { chunkText } from "../lib/chunker";
import { extractFromHtmlString, sanitizeText } from "../lib/extractors";

const FOLDER_ID_PREFIX = "folder:";

// Never change `type` between versions: synced sources are keyed to it.
export const freshserviceKnowledgeConnector = createKnowledgeConnector({
	type: "freshservice",
	label: "Freshservice",
	summary: "Synchronize Freshservice Solutions articles into a Cognigy Knowledge Store.",
	fields: [
		{
			key: "connection",
			label: "Freshservice connection",
			type: "connection",
			params: {
				connectionType: "freshservice",
				required: true
			}
		},
		{
			key: "categoryIds",
			label: "Category IDs (optional)",
			type: "text",
			description: "Comma-separated Solutions category IDs. Blank = all categories.",
			params: { required: false }
		},
		{
			key: "folderIds",
			label: "Folder IDs (optional)",
			type: "text",
			description: "Comma-separated folder IDs (sub-folders are included). Blank = all folders. When set, only these folders are fetched.",
			params: { required: false }
		},
		{
			key: "includeDrafts",
			label: "Include drafts",
			type: "toggle",
			description: "When off, only published articles (status=2) are ingested.",
			defaultValue: false,
			params: { required: false }
		},
		{
			key: "pageSize",
			label: "Page size",
			type: "text",
			description: "Items fetched per request (max 100).",
			defaultValue: "100",
			params: { required: false }
		}
	] as const,
	function: async ({ config, api, sources }) => {
		const { connection, categoryIds, folderIds, includeDrafts, pageSize } = config;
		const creds = connection as FreshserviceConnection;

		const client = new FreshserviceClient(creds.domain, creds.apiKey);

		const fetchOptions: FreshserviceFetchOptions = {
			categoryIds: parseIdList(categoryIds as string),
			folderIds: parseIdList(folderIds as string),
			includeDrafts: Boolean(includeDrafts),
			pageSize: clampPageSize(pageSize as string)
		};

		const ingestedIdentifiers = new Set<string>();

		for await (const { category, folder } of iterateFolders(client, fetchOptions)) {
			await ingestFolder(api, client, category, folder, fetchOptions, ingestedIdentifiers);
		}

		for (const existing of sources) {
			const id = existing.externalIdentifier;
			if (id && id.startsWith(FOLDER_ID_PREFIX) && !ingestedIdentifiers.has(id)) {
				await api.deleteKnowledgeSource({ knowledgeSourceId: existing.knowledgeSourceId });
			}
		}
	}
});

type ChunkData = Record<string, string | number | boolean>;

interface PreparedArticleChunk {
	text: string;
	article: FreshserviceArticleRecord;
	indexInArticle: number;
	totalInArticle: number;
}

async function ingestFolder(
	api: Parameters<typeof freshserviceKnowledgeConnector.function>[0]["api"],
	client: FreshserviceClient,
	category: FreshserviceCategory,
	folder: FreshserviceFolder,
	fetchOptions: FreshserviceFetchOptions,
	ingestedIdentifiers: Set<string>
): Promise<void> {
	const folderChunks: PreparedArticleChunk[] = [];
	const versionParts: string[] = [];

	for await (const article of iterateArticlesInFolder(client, category, folder, fetchOptions)) {
		if (!article.id) continue;
		let body = extractFromHtmlString(article.description);
		if (!body && article.description_text) body = sanitizeText(article.description_text);
		if (!body) continue;

		const articleChunks = chunkText(body);
		if (articleChunks.length === 0) continue;

		versionParts.push(`${article.id}:${article.updated_at}:${article.status}`);

		const headerLines: string[] = [`Article: ${sanitizeText(article.title || String(article.id))}`];
		if (article.updated_at) headerLines.push(`Updated: ${article.updated_at}`);
		const header = headerLines.join("\n");

		for (let i = 0; i < articleChunks.length; i++) {
			folderChunks.push({
				text: `${header}\n\n${articleChunks[i]}`,
				article,
				indexInArticle: i,
				totalInArticle: articleChunks.length
			});
		}
	}

	if (folderChunks.length === 0) return;

	const externalIdentifier = `${FOLDER_ID_PREFIX}${folder.id}`;
	const sourceName = sanitizeText(`${category.name} / ${folder.path ?? folder.name}`);
	const description = `Freshservice solutions folder ${folder.id} (category ${category.id})`;
	const tags: string[] = ["freshservice", `category:${category.id}`, `folder:${folder.id}`];

	// Hash of every ingested article's id + updated_at + status. Unlike "newest updated_at",
	// this also changes when an article is deleted, moved out or unpublished.
	const contentHash = createHash("sha256").update(versionParts.sort().join("|")).digest("hex");

	const knowledgeSource = await api.upsertKnowledgeSource({
		name: sourceName,
		description,
		tags,
		chunkCount: folderChunks.length,
		contentHashOrTimestamp: contentHash,
		externalIdentifier
	});

	ingestedIdentifiers.add(externalIdentifier);

	// null = Cognigy already has this exact version of the source.
	if (!knowledgeSource) return;

	for (let i = 0; i < folderChunks.length; i++) {
		const c = folderChunks[i];
		const data: ChunkData = {
			source: "freshservice",
			categoryId: category.id,
			categoryName: category.name,
			folderId: folder.id,
			folderName: folder.path ?? folder.name,
			articleId: c.article.id,
			articleTitle: sanitizeText(c.article.title),
			articleUrl: c.article.url,
			articleStatus: c.article.status,
			chunkIndexInArticle: c.indexInArticle,
			chunkCountInArticle: c.totalInArticle,
			chunkIndex: i,
			chunkCount: folderChunks.length
		};
		if (c.article.updated_at) data.lastModified = c.article.updated_at;
		if (c.article.tags && c.article.tags.length > 0) data.articleTags = c.article.tags.join(",");

		try {
			await api.createKnowledgeChunk({
				knowledgeSourceId: knowledgeSource.knowledgeSourceId,
				text: c.text,
				data
			});
		} catch (err: any) {
			const msg = err?.message ?? String(err);
			throw new Error(
				`createKnowledgeChunk failed ` +
				`[chunk ${i + 1}/${folderChunks.length}, folder ${folder.id}, article ${c.article.id}, ` +
				`textLen ${c.text.length}]: ${msg}`
			);
		}
	}
}

export function parseIdList(value: string | undefined): number[] {
	if (!value) return [];
	return value
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => Number(s))
		.filter((n) => Number.isFinite(n) && n > 0)
		.map((n) => Math.floor(n));
}

function clampPageSize(value: string | undefined): number {
	const n = Number(value);
	if (!Number.isFinite(n) || n <= 0) return 100;
	return Math.min(100, Math.max(1, Math.floor(n)));
}
