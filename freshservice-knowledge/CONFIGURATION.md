# Freshservice Knowledge Connector: configuration guide

## 1. Check API access first
Run these from a machine whose IP the Freshservice account allows. Replace `<KEY>` and `<domain>`.

```bash
# Expect 200 for both. Freshservice answers 403 access_denied for a wrong key, a missing permission AND an IP block,
# so a 403 alone does not tell you which one it is.
curl -s -o /dev/null -w '%{http_code}\n' -u '<KEY>:X' "https://<domain>/api/v2/agents/me"          # is the key valid?
curl -s -o /dev/null -w '%{http_code}\n' -u '<KEY>:X' "https://<domain>/api/v2/solutions/categories" # can it read Solutions?
```

If both return 200 on your machine but the sync still gets a 403, the account restricts API access by IP. The connector runs inside Cognigy, not on your laptop, so the Freshservice admin must allowlist the Cognigy outbound IPs. The IPs for each Cognigy SaaS environment are listed at [docs.cognigy.com/ai/administer/installation/ip-ranges-shared-environments](https://docs.cognigy.com/ai/administer/installation/ip-ranges-shared-environments).

## 2. Find the IDs

**If you can sign in to Freshservice,** read the IDs from the URL of the category or folder page:
- `https://<domain>/a/solutions/categories/<categoryId>`
- `https://<domain>/a/solutions/categories/<categoryId>/folders/<folderId>`

**If you only have a key,** list them from the API:
```bash
curl -s -u '<KEY>:X' "https://<domain>/api/v2/solutions/categories?per_page=100" | jq '.categories[] | {id, name}'
curl -s -u '<KEY>:X' "https://<domain>/api/v2/solutions/folders?category_id=<categoryId>&per_page=100" | jq '.folders[] | {id, name}'
curl -s -u '<KEY>:X' "https://<domain>/api/v2/solutions/articles?folder_id=<folderId>&per_page=100" | jq '.articles[] | {id, title, status, updated_at}'
```
`status` 2 means published, and 1 means draft. The connector skips drafts unless **Include drafts** is on.

## 3. Choose the scope
| Goal | Category IDs | Folder IDs |
|---|---|---|
| Everything | blank | blank |
| One category | `<categoryId>` | blank |
| Specific folders (fastest) | blank | `<folderId>` |
| Folders, but only if they belong to these categories | `<categoryId>` | `<folderId>` |

Setting Folder IDs fetches only those folders and their sub-folders, so no full category walk is needed. This is the best choice when a proof of concept covers a single folder.

## 4. Add the source and check the first sync
1. Open **Build → Knowledge**, open your store, select **+ Add Knowledge**, and choose **Type: Freshservice**. Pick the connection, set the IDs, and save.
2. **Sources:** expect one source per non-empty folder, named `<Category> / <Folder>`.
3. **Chunks:** open a chunk. Its data should show `articleTitle`, `articleUrl` and `source: freshservice`.
4. **Re-sync:** run **Sync now** again without changing anything in Freshservice. No chunks should be rewritten.
5. **Ask the agent:** ask a question that one article answers. The answer should name that article.

## 5. If the store already holds hand-made copies of the same articles
Delete those uploaded sources after the first sync. Otherwise the old and new copies compete in search.
