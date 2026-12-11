# Freshservice — Cognigy Knowledge Connector

A Cognigy.AI Knowledge Connector that syncs **Freshservice Solutions articles** into a Cognigy Knowledge Store. It runs on Cognigy's built-in Knowledge Connector sync schedule (daily by default in 2026.5+; time selectable in 2026.7+), and you can run it any time with **Sync now**.

> **Setting this up against a real tenant?** See [`CONFIGURATION.md`](CONFIGURATION.md) for API access checks, how to find category and folder IDs, and how to choose the sync scope.

It is built on the [`freshdesk-knowledge`](../freshdesk-knowledge/) connector in this repo and adapted to the Freshservice API. Freshservice nests and wraps its Solutions endpoints differently from Freshdesk, so the Freshdesk connector finishes a Freshservice sync with **zero sources and no error**.

| | Freshdesk connector | This connector |
|---|---|---|
| Categories | `/solutions/categories`, bare array | `/solutions/categories`, `{ categories: [...] }` |
| Folders | `/solutions/categories/{id}/folders` | `/solutions/folders?category_id={id}`, `{ folders: [...] }` |
| Articles | `/solutions/folders/{id}/articles` | `/solutions/articles?folder_id={id}`, `{ articles: [...] }` |
| Sub-folders | not followed | followed (`/solutions/folders/{id}/sub-folders`, up to 5 levels) |
| Folder IDs filter | walks every category, then filters | fetches only the listed folders (fast path) |
| Article link | none | `articleUrl` in each chunk's metadata |
| Change detection | newest `updated_at` | hash of every article's id, `updated_at` and status, which also catches deleted or unpublished articles |

## What it ingests

- **Articles:** every **published** article (`status = 2`) in scope. Turn on **Include drafts** to add drafts as well.
- **Sources:** one Knowledge Source per Solutions folder. Each is named `<Category> / <Folder>`, or `<Category> / <Folder> / <Sub-folder>` for a sub-folder, and has `externalIdentifier = folder:<id>`. Folders with no ingestable articles are skipped.
- **Article text:**
  - The article's HTML `description` is converted to plain text with `html-to-text`. If that comes out empty, `description_text` is used instead.
  - If an article's body isn't in the list response, the connector fetches that single article once.
  - The text is split into chunks of about 1,200 characters, overlapping by about 150 characters.
  - Each chunk is prefixed with `Article: <title>` and `Updated: <timestamp>`, so article boundaries survive retrieval inside a folder-grouped source.
- **Chunk metadata:** `source` (`freshservice`), `categoryId`, `categoryName`, `folderId`, `folderName`, `articleId`, `articleTitle`, `articleUrl`, `articleStatus`, `articleTags`, `lastModified`, `chunkIndexInArticle`, `chunkCountInArticle`, `chunkIndex`, `chunkCount`.

Read the metadata after a Search Extract Output or Knowledge Search as `input.knowledgeSearch.topK[i].chunkMetaData.articleTitle` and `chunkMetaData.articleUrl`. Use those, not `sourceMetaData`, because a source holds a whole folder.

**Not in v1:** attachments, embedded images, and translated versions of articles.

## Freshservice setup (one-time)

1. Sign in to Freshservice as an agent whose role can read Solutions (the knowledge base).
2. Open your profile (top-right) → **Profile Settings**. Copy **Your API Key** from the right-hand panel.
3. Note the Freshservice **domain**: either the subdomain (`acme`) or the full host (`acme.freshservice.com`). Sandbox hosts work too.
4. If the account restricts API access by IP, ask the Freshservice admin to allowlist your Cognigy environment's outbound IPs. They are listed at [docs.cognigy.com/ai/administer/installation/ip-ranges-shared-environments](https://docs.cognigy.com/ai/administer/installation/ip-ranges-shared-environments).

The connector authenticates with HTTP Basic, using the API key as the username and `X` as the password.

## Build

```bash
npm ci
npm run build     # transpile + freshservice-knowledge.tar.gz
```

The tarball contains `build/`, `package.json`, `package-lock.json`, `README.md` and `icon.png`. Cognigy installs the dependencies from the lock file on upload.

## Install into Cognigy.AI

These steps follow the GUI method in [docs.cognigy.com/ai/for-developers/extensions](https://docs.cognigy.com/ai/for-developers/extensions):

1. In your Project, open **Manage → Extensions** and select **Upload Extension**.
2. Choose `freshservice-knowledge.tar.gz`, then wait until **Freshservice (Knowledge Connector)** appears in the list.
3. Open **Build → Knowledge** and open or create a Knowledge Store.
4. Select **+ Add Knowledge**, then choose **Type: Freshservice**.
5. Create the **Freshservice (API key)** connection, fill in the fields below, and save.
6. Cognigy runs the first sync straight away. After that, syncs follow the store's schedule.

**To update the connector:** bump `version` in `package.json`, rebuild, then go to **Manage → Extensions**, open the Extension, choose **Update**, and upload the new tarball.
- **Never change the connector `type`** (`freshservice`). Synced sources are keyed to it, and changing it orphans them.

## Configuration

### Freshservice Connection fields

| Field | Notes |
|---|---|
| `domain` | `acme`, `acme.freshservice.com` or `https://acme-sandbox.freshservice.com`. Any path is removed. |
| `apiKey` | The API key of an agent who can read Solutions. Mark it as secret. |

### Knowledge Source fields (per instance of the connector)

| Field | Default | Notes |
|---|---|---|
| Freshservice connection | (none) | Required. |
| Category IDs | all | Comma-separated. |
| Folder IDs | all | Comma-separated. When set, only these folders and their sub-folders are fetched. Combined with Category IDs using AND. |
| Include drafts | off | |
| Page size | 100 | 1 to 100. |

## Sync semantics

- `api.upsertKnowledgeSource` is called once per non-empty folder with `externalIdentifier = "folder:<folder_id>"` and `contentHashOrTimestamp` = a SHA-256 of the folder's sorted `id:updated_at:status` strings.
- **Unchanged folders:** if the hash is unchanged, `upsertKnowledgeSource` returns null and nothing is re-chunked.
- **Changed folders:** a folder whose hash changed is re-chunked in full. Because the hash covers every article, deleting or unpublishing an article also triggers a re-chunk (a max-`updated_at` timestamp would miss that).
- **Removed folders:** after the loop, sources this connector created (`folder:` prefix) are deleted with `api.deleteKnowledgeSource` when their folder is no longer in scope. Sources written by other connectors or uploaded by hand are left alone.

## API endpoints used

- `GET /api/v2/solutions/categories` — category listing (skipped when only Folder IDs are set).
- `GET /api/v2/solutions/categories/{id}` — category name for the Folder IDs fast path.
- `GET /api/v2/solutions/folders?category_id={id}` — folders within a category.
- `GET /api/v2/solutions/folders/{id}` — a single folder (Folder IDs fast path).
- `GET /api/v2/solutions/folders/{id}/sub-folders` — sub-folders. If an account returns 404 here, recursion stops for that folder and the sync continues.
- `GET /api/v2/solutions/articles?folder_id={id}` — articles within a folder.
- `GET /api/v2/solutions/articles/{id}` — only when a list entry has no body.

List calls page with `page` / `per_page` and stop when a page returns fewer than `per_page` items. The HTTP client retries 429, 503 and 504 up to 3 times, honouring `Retry-After`, with exponential backoff capped at 10 s. Each request times out after 15 s. These limits are lower than the other connectors' (5 attempts, 60 s) to stay well inside Cognigy's extension execution limits.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `status=403` `access_denied` | Freshservice uses this one response for three causes: a wrong or revoked key, an agent role without Solutions read, or an IP-restricted account. Test with `curl -u KEY:X https://<domain>/api/v2/agents/me` from a network the account allows. A 403 there means the key or role is the problem. A 200 there, with a 403 from Cognigy, means the account restricts by IP: allowlist the Cognigy outbound IPs (see Freshservice setup, step 4). |
| `status=401` | Wrong or revoked API key. |
| Sync succeeds with zero sources | All articles in scope are drafts or empty, or the IDs don't match. Check them with the curl commands in CONFIGURATION.md. |
| Every answer names the same "article" | The Flow reads `sourceMetaData` (the folder) instead of `chunkMetaData.articleTitle`. |
| HTML noise in chunks | Content runs through `html-to-text` (`a` ignored, `img/script/style` skipped). Extend `extractors.ts` for unusual embedded structures. |

## Repo layout

```
freshservice-knowledge/
├── README.md
├── CONFIGURATION.md
├── icon.png
├── package.json
├── package-lock.json
├── tsconfig.json
├── freshservice-knowledge.tar.gz
└── src/
    ├── module.ts
    ├── connections/freshserviceConnection.ts
    ├── knowledgeConnectors/freshserviceConnector.ts
    └── lib/
        ├── articleFetch.ts         Freshservice Solutions walk, unwrapping, sub-folders, fast path
        ├── freshserviceClient.ts   axios client, retries, error messages
        ├── freshserviceAuth.ts     domain normalisation, Basic auth header
        ├── extractors.ts           HTML → text
        └── chunker.ts              paragraph-aware chunking
```
