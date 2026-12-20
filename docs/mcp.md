# MCP server

Castcut includes a local **stdio** Model Context Protocol (MCP) server so desktop and coding agents (Claude Desktop, Claude Code, and similar clients) can inspect Castcut through its existing HTTP API.

**Nothing new listens on the network.** Your MCP client starts `scripts/mcp-server.mjs` over stdin/stdout, and the script calls Castcut with a scoped, revocable `mcp_` token.

## Requirements

- Node.js 24 or newer (matches Castcut's runtime; no extra dependencies are installed).
- Server storage enabled (`PROMPT_DATA_DIR` set).

## 1. Create an MCP token

- **Sign-in on:** open **Profile → Security → MCP tokens**.
- **Sign-in off:** open **Settings → Automation → MCP tokens**.

Give the token a label, pick only the scopes the client needs, and click **Create token**. The plaintext token (`mcp_…`) is shown once; Castcut stores only its SHA-256 hash.

You can revoke a token at any time from the same section. Revocation takes effect immediately.

### Scopes

| Scope          | Kind            | What it allows                                                                                                                            |
| -------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `read:status`  | Read            | Server health (LLM, ComfyUI, storage, sign-in), your active job summaries, and your ComfyUI queue jobs on the server-configured instance. |
| `read:runs`    | Read            | List your runs and read each run's summary and sanitized "What it did" log.                                                               |
| `read:gallery` | Read            | Search your Gallery metadata (ids, prompts, tags, ratings). No pictures, URLs, or workflows.                                              |
| `write:runs`   | Write (confirm) | Start, pause, or cancel your own shot runs (`confirm: true` required).                                                                    |
| `read:media`   | Read            | Fetch thumbnails or original images (max 4 MiB) of your own Gallery entries whose adult check has passed.                                 |

Delete, export, archive, backup/restore, settings, and user/token management are never exposed to MCP tokens.

**About `confirm: true`:** the write tool needs `confirm: true` in its arguments, but the MCP client fills that in itself, so it is a guard against a mistaken call, not a person's approval. The human step is your MCP client's own tool approval: leave approval on for `castcut_run_action`.

## 2. Configure your MCP client

### Claude Desktop

Add an entry to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "castcut": {
      "command": "node",
      "args": ["/path/to/castcut/scripts/mcp-server.mjs"],
      "env": {
        "CASTCUT_URL": "http://127.0.0.1:47832",
        "CASTCUT_MCP_TOKEN": "mcp_paste_your_token_here"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add castcut \
  -e CASTCUT_URL=http://127.0.0.1:47832 \
  -e CASTCUT_MCP_TOKEN=mcp_paste_your_token_here \
  -- node /path/to/castcut/scripts/mcp-server.mjs
```

### Environment variables

| Variable                        | Default                  | Purpose                                                                                                                     |
| ------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `CASTCUT_MCP_TOKEN`             | _(required)_             | Scoped `mcp_` token created in Castcut.                                                                                     |
| `CASTCUT_URL`                   | `http://127.0.0.1:47832` | Base URL of your running Castcut server.                                                                                    |
| `CASTCUT_MCP_ALLOW_REMOTE_HTTP` | unset                    | Set to `1` only if you intentionally connect over plain `http://` to a non-loopback host (not recommended; use `https://`). |

## Available tools

| Tool                     | Scope          | Notes                                                                                                                                                                        |
| ------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `castcut_status`         | `read:status`  | Health flags and your own job summaries.                                                                                                                                     |
| `castcut_queue`          | `read:status`  | Your jobs on the server-configured ComfyUI (requires `comfyui-api` feature when sign-in is on).                                                                              |
| `castcut_runs`           | `read:runs`    | Recent runs (`castId`, `limit`).                                                                                                                                             |
| `castcut_run_detail`     | `read:runs`    | One run's summary and recent "What it did" log (`id`, `logLimit`).                                                                                                           |
| `castcut_what_it_did`    | `read:runs`    | Sanitized "What it did" log entries (`id`, `limit`, `after`).                                                                                                                |
| `castcut_gallery_search` | `read:gallery` | Paged metadata search (`q`, `tag`, `status`, `favorite`, `minRating`, `limit`, `offset`). Requires `gallery` feature when sign-in is on.                                     |
| `castcut_run_action`     | `write:runs`   | Start, pause, or cancel your own run (`confirm: true`, `id`, `action`).                                                                                                      |
| `castcut_gallery_image`  | `read:media`   | Fetch a thumbnail (`thumb`, default) or `original` image (max 4 MiB) for your own Gallery entry whose adult check has passed (`id`, `variant`, `index`). Requires `gallery`. |

## Security and data model

- **Default-deny gate:** in `src/proxy.ts`, requests carrying an `mcp_` token are rejected (`403`) on every route outside the explicit allowlist — including `/api/storage`, `/api/settings/*`, `/api/auth/*`, `/api/mcp/tokens`, `/api/health`, and `DELETE` endpoints.
- **`PROMPT_API_TOKEN` is not required for `mcp_` tokens:** like personal `pt_` API keys, a valid `mcp_` token is accepted on its allowlisted routes without the shared `PROMPT_API_TOKEN` secret, even when that variable is set. The token itself is the credential; creating one already needs a signed-in session (sign-in on) or a same-origin request (sign-in off).
- **No cookie fallback:** if an `mcp_` token is sent alongside a browser session cookie, the cookie is ignored so the token can never escalate.
- **Auth-mode symmetry:** a token created while sign-in is off cannot be used after sign-in is turned on, and vice versa.
- **Own rows only:** when sign-in is on, every Phase 1 read endpoint is scoped strictly to the token's own user (even for an administrator's token — other users' runs, Gallery rows, and untraced ComfyUI jobs are not returned).
- **Adult gate:** `castcut_gallery_search` uses the same exit rule as every other route that sends a take out of the app: a row is skipped when its own adult check, or that of any picture it was made from (its parent, that one's parent, a film's shots), is `pending`, `withheld` or `unchecked`, or when the server's held list names it by entry id, prompt id or one of its own files. A take whose check is still running is skipped too. If the held list can't be read, the search returns `503` and lists nothing. No pictures, `workflowJson`, file paths, or check reasons are returned.
- **Pictures (`castcut_gallery_image`, `read:media`):** only a picture whose adult check has passed is served, its own mark or one inherited from what it was made from. A `pending`, `withheld` or `unchecked` picture, one the server's held list names (by entry id, prompt id or one of its own files), and anything when that list can't be read are refused (`404`), even for their owner. The image bytes are checked against the adult record by their SHA-256 hash too.
- **Every picture is checked by the server before MCP serves it; the first request for one not yet checked answers 409 with Retry-After.** Whatever mark its entry carries, a picture is not served until the server's own check has cleared it. The first ask starts its picture check, the same check a Gallery ZIP or a Cut package runs, and answers `409` with a `Retry-After` header: "This picture is waiting for the picture check. Try again in a few minutes." Once the check passes, the picture is served; if it withholds the picture, it stays refused (there is no way yet to release a withheld result through MCP or the Gallery), and the server holds its Gallery entry as it holds one the Gallery's own check withheld: the Gallery ZIP, the backup, films, review links, exports and any take made from it leave it out too. The hold is written when the check reaches its verdict, whether or not the client asks again. The server keeps a record of each picture whose check is still running, so a restart doesn't lose it: at start-up it holds any picture whose check was withheld meanwhile and starts the unfinished checks again. Saving the entry again in the Gallery doesn't lift it, whatever mark the save carries. If the check can't run on this install yet, the answer says so (`Retry-After` is 180 seconds while a check is running, 600 seconds while it can't run).
- **Search still shows `adultCheckState: 'none'` after a picture's check passes:** the check started by an MCP ask records its answer for the picture file only. Nothing is written to the Gallery entry, so its own check state doesn't change. A withheld result is the exception: the entry is then held and search leaves it out.
- **No wildcard CORS or caching:** `/api/mcp/*` responses omit `Access-Control-Allow-Origin` and return `Cache-Control: private, no-store`.
- **Single-user (sign-in off) note:** `/api/mcp/tokens` requires a same-origin request (`Origin`/`Referer`/`Sec-Fetch-Site: same-origin`) and `Content-Type: application/json` on `POST`/`DELETE`. That blocks cross-origin browser pages, not another local process running on the same host.
- **Audit logging:** token creation, revocation, every confirmed write action (without prompt text or raw tokens), and throttled denied calls for recognized `mcp_` tokens are recorded in `audit_log`.
- **Rollback safety:** `mcp_` tokens live in their own `mcp_tokens` table and use a distinct prefix. Older Castcut releases only accept `pt_` personal API keys and reject `mcp_` tokens.
