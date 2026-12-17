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

| Scope | Kind | What it allows |
| --- | --- | --- |
| `read:status` | Read | Server health (LLM, ComfyUI, storage, sign-in), your active job summaries, and your ComfyUI queue jobs on the server-configured instance. |
| `read:runs` | Read | List your runs and read each run's summary and sanitized "What it did" log. |
| `read:gallery` | Read | Search your Gallery metadata (ids, prompts, tags, ratings). No pictures, URLs, or workflows. |
| `write:queue` | Write (confirm) | Queue a single still prompt to the server-configured ComfyUI (`confirm: true` required). |
| `write:runs` | Write (confirm) | Start, pause, or cancel your own shot runs (`confirm: true` required). |
| `write:recheck` | Write (confirm) | Run the server's adult-appearance check on one of your kept Gallery entries (`confirm: true` required). |
| `read:media` | Read | Fetch thumbnails or original images (max 4 MiB) for your own Gallery entries that have no held or withheld adult-check mark. |

Delete, export, archive, backup/restore, settings, and user/token management are never exposed to MCP tokens.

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

| Variable | Default | Purpose |
| --- | --- | --- |
| `CASTCUT_MCP_TOKEN` | *(required)* | Scoped `mcp_` token created in Castcut. |
| `CASTCUT_URL` | `http://127.0.0.1:47832` | Base URL of your running Castcut server. |
| `CASTCUT_MCP_ALLOW_REMOTE_HTTP` | unset | Set to `1` only if you intentionally connect over plain `http://` to a non-loopback host (not recommended; use `https://`). |

## Available tools

| Tool | Scope | Notes |
| --- | --- | --- |
| `castcut_status` | `read:status` | Health flags and your own job summaries. |
| `castcut_queue` | `read:status` | Your jobs on the server-configured ComfyUI (requires `comfyui-api` feature when sign-in is on). |
| `castcut_runs` | `read:runs` | Recent runs (`castId`, `limit`). |
| `castcut_run_detail` | `read:runs` | One run's summary and recent "What it did" log (`id`, `logLimit`). |
| `castcut_what_it_did` | `read:runs` | Sanitized "What it did" log entries (`id`, `limit`, `after`). |
| `castcut_gallery_search` | `read:gallery` | Paged metadata search (`q`, `tag`, `status`, `favorite`, `minRating`, `limit`, `offset`). Requires `gallery` feature when sign-in is on. |
| `castcut_queue_still` | `write:queue` | Queue a single still (`confirm: true`, `prompt`, optional `negativePrompt`, `model`, `seed`, `width`, `height`, `steps`, `cfg`). Ignores custom URLs/workflows. Requires `comfyui-api`. |
| `castcut_run_action` | `write:runs` | Start, pause, or cancel your own run (`confirm: true`, `id`, `action`). |
| `castcut_recheck` | `write:recheck` | Run the server's own vision LLM adult-appearance check on a kept Gallery entry (`confirm: true`, `entryId`, optional `clothed`, `index`). Requires `gallery`. |
| `castcut_gallery_image` | `read:media` | Fetch a thumbnail (`thumb`, default) or `original` image (max 4 MiB) for your own Gallery entry with no held/withheld mark (`id`, `variant`, `index`). Requires `gallery`. |

## Security and data model

- **Default-deny gate:** in `src/proxy.ts`, requests carrying an `mcp_` token are rejected (`403`) on every route outside the explicit allowlist — including `/api/storage`, `/api/settings/*`, `/api/auth/*`, `/api/mcp/tokens`, `/api/health`, and `DELETE` endpoints.
- **No cookie fallback:** if an `mcp_` token is sent alongside a browser session cookie, the cookie is ignored so the token can never escalate.
- **Auth-mode symmetry:** a token created while sign-in is off cannot be used after sign-in is turned on, and vice versa.
- **Own rows only:** when sign-in is on, every Phase 1 read endpoint is scoped strictly to the token's own user (even for an administrator's token — other users' runs, Gallery rows, and untraced ComfyUI jobs are not returned).
- **Adult gate:** `castcut_gallery_search` skips every row hidden by `isGalleryEntryHidden` as well as any row whose adult check is `pending`, `withheld`, or `unchecked`. `castcut_gallery_image` (`read:media`) is stricter than the in-app media reader: it checks both the entry id and the SHA-256 hash of the image bytes and returns `404` for **any** `pending`, `unchecked`, `withheld`, or marked item (including when the adult register cannot be read), even when requested by its owner.
- **No wildcard CORS or caching:** `/api/mcp/*` responses omit `Access-Control-Allow-Origin` and return `Cache-Control: private, no-store`.
- **Single-user (sign-in off) note:** `/api/mcp/tokens` requires a same-origin request (`Origin`/`Referer`/`Sec-Fetch-Site: same-origin`) and `Content-Type: application/json` on `POST`/`DELETE`. That blocks cross-origin browser pages, not another local process running on the same host.
- **Audit logging:** token creation, revocation, every confirmed write action (without prompt text or raw tokens), and throttled denied calls for recognized `mcp_` tokens are recorded in `audit_log`.
- **Rollback safety:** `mcp_` tokens live in their own `mcp_tokens` table and use a distinct prefix. Older Castcut releases only accept `pt_` personal API keys and reject `mcp_` tokens.
