# Configuration & deployment

Environment variables, security, production checklist, and Docker. For Heal & ready, second GPU, backup restore, and invite email, start with the [operator guide](operator.md).

## Security notes

This app is designed for a **trusted local / LAN** setup. By default the HTTP API is open (CORS `*`) so ComfyUI custom nodes and CLI tools can call it. **Auth-off is localhost-only.**

When exposing beyond localhost:

1. Set `PROMPT_AUTH_ENABLED=true` (the Docker compose file defaults to it). With no `PROMPT_ADMIN_PASSWORD` there is no account until the first visit: the sign-in page asks for the admin's username and password (8+ characters, not a common default). On a server other machines can reach (bind `0.0.0.0`, `PROMPT_EXPOSED`, a public `PROMPT_API_URL`) it also asks for a one-time **setup code** the server prints in its log (`docker compose logs castcut`) and keeps in `<data>/auth/setup-code` until the account exists. A `PROMPT_ADMIN_PASSWORD` instead creates the admin on start and is applied again only when it changes, so a password changed in the app sticks. `PROMPT_ADMIN_PASSWORD=admin` is refused at startup.
2. The session secret is made on first start and kept in `<data>/auth/session-secret` (owner-only). `PROMPT_SESSION_SECRET` overrides it (older installs that used `PROMPT_API_TOKEN` as the secret keep doing so). Startup fails closed only when neither is set and the data folder can't be written.
3. The UI counts as same-origin when it is opened at `localhost`, an IP address (the machine's LAN address), the name a reverse proxy forwards in `X-Forwarded-Host` (nginx: `proxy_set_header X-Forwarded-Host $host;`; Caddy and Traefik send it), or a hostname listed in `PROMPT_TRUSTED_HOSTS` — use that list only for a proxy that sends no `X-Forwarded-Host`, or the login is refused with _Unauthorized_. The proxy should send `X-Forwarded-Proto` so the session cookie is `Secure` over HTTPS (it is left off over plain HTTP, where browsers drop it). Scripts and ComfyUI nodes use a personal `pt_…` key from Profile → API keys; `PROMPT_API_TOKEN` is an optional shared service token (it bypasses user login — keep it secret), and with it set, cross-origin and non-browser clients must send `Authorization: Bearer <token>`. After a restart the server picks up runs, Cut renders, the writer and the rest inside its own process, so it needs no token and makes no call over HTTP for them. If one doesn't resume, the administrator gets a danger notice saying which one and why. The scheduled batch and user maintenance still call the server's own routes. They send the token only to a loopback address (`127.0.0.1` on the server's port, never a public `PROMPT_API_URL`) and never follow a redirect. With sign-in on, they need `PROMPT_API_TOKEN`. The server reaches its own routes on `127.0.0.1` at its `PORT`, so a server bound only to a LAN address can't run the scheduled batch or user maintenance; that failure, like a refused call, shows as a notice to the administrator.
4. The server talks only to the ComfyUI and Diffusers addresses it is configured with (see **Engine addresses** below); a request naming any other address gets HTTP 400. Set `COMFYUI_ALLOW_CLIENT_URL=false` as well so callers cannot pick among them, and `COMFYUI_ALLOWED_HOSTS` for a hostname allowlist.
5. In Docker, the compose file in `docker/` publishes on `CASTCUT_BIND` and tells the app the same address (`PROMPT_BIND_HOST`): on a network address the app refuses to start with sign-in off. Do not run `0.0.0.0` binds with auth off.
6. Webhook dispatch blocks private/metadata URLs unless `WEBHOOK_ALLOW_PRIVATE=true`.
7. Invite, reset and notice emails link to the address an admin last signed in at; set `PROMPT_API_URL` to pin another public origin. A non-loopback `PROMPT_API_URL` is treated as network-exposed and requires auth.
8. Per-client rate limits and the sign-in throttle use the proxy's `X-Real-IP` / last `X-Forwarded-For` when they are sent (`TRUST_PROXY_HEADERS` unset). Set `TRUST_PROXY_HEADERS=false` to ignore them; on a server reached directly a made-up header only dodges the per-client limit — the per-username sign-in limit (5 failures / 15 min) still holds.

Startup fail-closed signals (`src/lib/checks/bind-exposure-check.ts`): `PROMPT_EXPOSED`, bind host `0.0.0.0`/`::` (`HOSTNAME` / `HOST` / `PROMPT_BIND_HOST`), or a non-loopback `PROMPT_API_URL`. Escape hatch: `PROMPT_ALLOW_INSECURE_AUTH=1` (logs loudly; never use on a reachable network). Desktop shells (`PROMPT_DESKTOP`) are always treated as local.

## Production checklist

Before exposing Castcut beyond a trusted LAN:

- [ ] In Docker, publish beyond the host (`CASTCUT_BIND=0.0.0.0`) only with sign-in on (the compose default); create the admin on first visit with the setup code from `docker compose logs castcut`
- [ ] Confirm Settings → Overview shows Auth = accounts on
- [ ] Create the admin on the sign-in page (or set a strong `PROMPT_ADMIN_PASSWORD`; `admin` is refused at startup)
- [ ] Back up `<data>/auth/session-secret` with the data folder (or set `PROMPT_SESSION_SECRET`): a new secret signs everyone out
- [ ] Enable `PROMPT_AUTH_ENABLED=true` and create non-admin users with blocked features as needed
- [ ] Never set `PROMPT_ALLOW_INSECURE_AUTH=1` on a reachable network
- [ ] Give CLI/ComfyUI nodes a per-user `pt_…` key from Profile → API keys (`PROMPT_API_TOKEN` only where a shared service token is needed)
- [ ] Configure SMTP (`PROMPT_SMTP_*` + `PROMPT_EMAIL_FROM`, or Settings → Users → SMTP) and send a test
- [ ] Sign in once as admin at the public address (emails link there), or pin it with `PROMPT_API_URL`
- [ ] Set `COMFYUI_ALLOW_CLIENT_URL=false` and pin `COMFYUI_API_URL` or `COMFYUI_POOL`
- [ ] If using `COMFYUI_ALLOWED_HOSTS`, include every pool hostname (Settings cluster copies a snippet)
- [ ] Back up `PROMPT_DATA_DIR` (`studio.sqlite` plus `-wal`/`-shm`, leftover `*.json.imported`, export snapshots) on a schedule
- [ ] Export a studio backup JSON after the first real session (Settings → Overview)
- [ ] Run `npm run lint`, `npm test`, and `npm run test:e2e` before deploy (CI runs these on push)
- [ ] For Playwright with auth enabled locally, credentials load from `.env.local` (`PROMPT_ADMIN_*`) or set `PROMPT_E2E_USERNAME` / `PROMPT_E2E_PASSWORD`
- [ ] Hard auth lane: `PROMPT_AUTH_ENABLED=true` plus `npm run test:e2e:ops:auth` (`PROMPT_E2E_AUTH=1` fails closed if login is disabled or credentials fail)

**Batch tools:** Topics and Variations show per-row readiness scores; toggle **Ready only** before queueing. Workflow library **Apply bindings** injects `{{POSITIVE}}` / `{{NEGATIVE}}` placeholders from suggested node maps. Gallery **Tag untagged** backfills vision tags on completed entries.

## Running behind a reverse proxy

Castcut can be reached through nginx, Caddy, Traefik or a tunnel. Checklist:

- **Login on.** `PROMPT_AUTH_ENABLED=true`, a long random `PROMPT_SESSION_SECRET`, your own `PROMPT_ADMIN_PASSWORD` (startup refuses the defaults). Turn on an authenticator (TOTP) for the admin under Profile.
- **Your public name.** `PROMPT_TRUSTED_HOSTS=castcut.example.com` — the browser's origin must be recognised or every request (login included) is refused with _Unauthorized_. Only names you list are trusted; IP addresses and `localhost` already are.
- **The client's address.** `TRUST_PROXY_HEADERS=true`, and have the proxy **set** `X-Real-IP` (or append to `X-Forwarded-For` — Castcut reads the last entry, the one the proxy added, never the first). Rate limits and the login throttle use it; without it every visitor shares one limit.
- **HTTPS.** Terminate TLS at the proxy, send `X-Forwarded-Proto` (the session cookie is then `Secure`) and add HSTS there (`Strict-Transport-Security: max-age=31536000`).
- **Bind Castcut to loopback** when the proxy runs on the same machine (`HOSTNAME=127.0.0.1` / `-H 127.0.0.1`), so nobody can skip the proxy and its TLS. Keep ComfyUI (8188) and the LLM server on loopback or a private network — never forward them.
- **Uploads and long renders.** Allow large bodies (`client_max_body_size 200m`) and long reads (`proxy_read_timeout 600s`) for clip encodes.

What Castcut does on its side (2.6): signed-out visitors get only _is it up_ from `/api/health` and no admin username from `/api/auth/session`; 5 failed sign-ins for a username lock it for 15 minutes (20 per client address), whatever address they come from; the server refuses to fetch private or local addresses for shot and webhook URLs (checked after DNS resolution); a request may not name its own ComfyUI address while login is on (`COMFYUI_ALLOW_CLIENT_URL`, unset); pages send `X-Frame-Options`, `frame-ancestors 'self'`, `nosniff`, a referrer policy and no `X-Powered-By`.

nginx example:

```nginx
server {
  listen 443 ssl http2;
  server_name castcut.example.com;
  # ssl_certificate / ssl_certificate_key …
  add_header Strict-Transport-Security "max-age=31536000" always;
  client_max_body_size 200m;

  location / {
    proxy_pass http://127.0.0.1:47832;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 600s;
  }
}
```

## Docker

Everything lives in the [`docker/`](https://github.com/doodersrage/castcut/tree/main/docker) folder: one compose file and one settings file.

```bash
cd docker
cp .env.example .env        # fill in ComfyUI, the LLM, and a sign-in password + secret
docker compose up -d --build
docker compose logs -f castcut   # a missing password or secret is reported here
```

Open `http://<docker host>:47832`. `.env` is the only file to edit, and changes apply on `docker compose up -d` (no rebuild needed).

- **ComfyUI / LLM on the Docker host:** use `http://host.docker.internal:<port>` (works on Linux too, through the compose file's `host-gateway`). ComfyUI must listen beyond localhost (`--listen`), or the container cannot reach it. On another machine, use that machine's address.
- **LM Studio from Docker or another machine:** in LM Studio's **Developer** tab turn on **Serve on Local Network**, then stop and start its server (the setting only applies on a restart). Without it LM Studio only answers on its own machine, and the container gets "Connection refused". To test from the container: `docker exec <container> wget -qO- -T 5 http://<lm-studio-host>:1234/v1/models` should print the model list.
- **The LLM address comes only from `LLM_API_BASE_URL`.** Settings → LLM shows "Uses LLM_API_BASE_URL from the server" and can't change it. After editing it in `.env`, recreate the container with `docker compose up -d`; `docker restart` (or `docker compose restart`) keeps the old value.
- **Who can open it:** `CASTCUT_BIND=0.0.0.0` (the default) publishes on your network, and the app refuses to start unless sign-in is on with a real `PROMPT_ADMIN_PASSWORD` and `PROMPT_SESSION_SECRET` (`openssl rand -hex 32`). `CASTCUT_BIND=127.0.0.1` keeps it on the Docker host only, and then sign-in may be off. The compose file passes the same address to the app as `PROMPT_BIND_HOST`, so the startup check sees where the port really is.
- **Reverse proxy:** set `PROMPT_TRUSTED_HOSTS` to the public name, `TRUST_PROXY_HEADERS=true` and `PROMPT_API_URL`, and allow request bodies of at least 40 MB (a Pictures backup restore uploads 32 MB pieces).
- **Your data** (Cast, Gallery, settings, kept renders) lives in the `castcut_data` volume at `/data`, and survives rebuilds and image updates.
- **Extras:** `docker compose --profile llm up -d` adds the LLM (llama.cpp with the NSFWVision Qwen3-VL model on an NVIDIA GPU; set `LLM_API_BASE_URL=http://llm:8080/v1`); `--profile ollama` adds a local Ollama (`LLM_API_BASE_URL=http://ollama:11434/v1`); `--profile comfyui` adds a ComfyUI container.

**Moving an existing install in.** Either use the app: on the old server use _Settings → Data → Export backup_ and _Download pictures backup_; on the new server _Import backup_, then _Restore pictures backup_. A restore keeps the pictures the new server already has and says how many differ. Or copy the old `PROMPT_DATA_DIR` folder into the volume, with the old app stopped so `studio.sqlite` is complete:

```bash
docker compose down
docker run --rm -v docker_castcut_data:/data -v /path/to/old-data:/src alpine \
  sh -c 'cp -a /src/. /data/ && chown -R 1001:1001 /data'
docker compose up -d
```

(The volume is named `<compose project>_castcut_data`, which is `docker_castcut_data` when run from `docker/`; `docker volume ls` shows it.) Plates are pictures in ComfyUI's `input/` and `output/` folders. If the new server uses a different ComfyUI, the Pictures backup carries them; with a folder copy, copy those ComfyUI folders too.

**Without compose** (published image, from [GitHub Releases](https://github.com/doodersrage/castcut/releases); see [Releases](releasing.md)). This publishes on your network, so other machines can open `http://<docker host>:47832`, and sign-in is required:

```bash
docker run -d --name castcut --restart=always \
  -p 47832:47832 \
  -v castcut_data:/data \
  --add-host=host.docker.internal:host-gateway \
  -e PROMPT_AUTH_ENABLED=true \
  -e PROMPT_ADMIN_PASSWORD='choose-a-password' \
  -e PROMPT_SESSION_SECRET="$(openssl rand -hex 32)" \
  -e COMFYUI_API_URL=http://host.docker.internal:8188 \
  -e LLM_API_BASE_URL=http://host.docker.internal:1234/v1 \
  ghcr.io/doodersrage/castcut:latest
```

Generate the session secret once and keep it, because a new one signs everyone out: put these lines in a file and pass `--env-file castcut.env` instead of the `-e` flags.

**Only on the Docker host** (a browser on that same machine; nothing else can reach it, which is useless for a VM or a server): publish on loopback and tell the app so, and sign-in may be off:

```bash
docker run -d --name castcut --restart=always \
  -p 127.0.0.1:47832:47832 -e PROMPT_BIND_HOST=127.0.0.1 \
  -v castcut_data:/data --add-host=host.docker.internal:host-gateway \
  -e COMFYUI_API_URL=http://host.docker.internal:8188 \
  ghcr.io/doodersrage/castcut:latest
```

Inside the container the server always listens on `0.0.0.0`, which the startup check counts as network-exposed. `PROMPT_BIND_HOST=127.0.0.1` tells it the port is really only published on loopback; without it, a sign-in-off container refuses to start. Docker Hub (`doodersrage/castcut`) is updated on the same release when Hub secrets are set. Build locally with `docker build -t castcut .`.

## LLM configuration

### Built-in LLM (no LM Studio)

Settings → LLM → **Built-in LLM** installs llama.cpp's server (a pinned release, Vulkan build on Linux and Windows, Metal on Mac) and one vision-language model into the data folder, and runs it itself: it starts when an LLM call needs it, stops after 15 idle minutes (`LOCAL_LLM_IDLE_MINUTES`) and when ComfyUI runs out of memory, and Settings shows its context (8,192 / 16,384 / 32,768 tokens). The default model, NSFWVision Qwen3-VL 8B, writes Story and reads stills for the checks; when LM Studio already downloaded it, nothing is downloaded. While it is on it takes the place of `LLM_API_BASE_URL` (a hosted provider picked in the browser still wins). Optional: `LOCAL_LLM_PORT` (default 8191), `LOCAL_LLM_GPU_LAYERS` (default all; `0` runs it on the CPU). Not in the Alpine Docker image — use `docker compose --profile llm` there.

### Built-in LLM in Docker {#llm-in-docker}

The Castcut image is Alpine (musl), and llama.cpp's builds need glibc — so in Docker,
Settings → LLM says _"This server's system … can't run llama.cpp's builds"_. Run llama.cpp's
own server container beside Castcut instead. It is the same server and model the built-in
LLM uses; it just stays running.

=== "Our compose file"

    In `docker/.env`:

    ```bash
    LLM_API_BASE_URL=http://llm:8080/v1
    LLM_MODEL=castcut-local
    LLM_VISION_MODEL=castcut-local
    ```

    Then start Castcut with the `llm` profile:

    ```bash
    cd docker
    docker compose --profile llm up -d
    docker compose logs -f llm     # first start downloads the model (~6 GB)
    ```

    It needs an NVIDIA GPU and the NVIDIA Container Toolkit. The model is kept in the
    `llm_models` volume, so later starts are quick.

=== "Your own docker run"

    For a Castcut container you started yourself (or on another machine). NVIDIA GPU:

    ```bash
    docker run -d --name castcut-llm --restart unless-stopped --gpus all \
      -p 8080:8080 -v castcut_llm_models:/root/.cache/llama.cpp \
      ghcr.io/ggml-org/llama.cpp:server-cuda \
      -hf GitMylo/nsfwvision-qwen3-vl-8b-v3-gguf:Q4_K_M \
      --host 0.0.0.0 --port 8080 -c 8192 -ngl 99 --jinja --alias castcut-local
    ```

    Then in Castcut's environment:

    ```bash
    LLM_API_BASE_URL=http://<llm host>:8080/v1   # host.docker.internal on the same host
    LLM_MODEL=castcut-local
    LLM_VISION_MODEL=castcut-local
    ```

    and restart Castcut (`docker restart castcut`). Putting both on one Docker network
    (`docker network create castcut`, `--network castcut` on both) lets you use
    `http://castcut-llm:8080/v1` and drop the `-p 8080:8080`.

**Other hardware** — swap the image tag:

| GPU                  | Image                                      | Extra flags                           |
| -------------------- | ------------------------------------------ | ------------------------------------- |
| NVIDIA               | `ghcr.io/ggml-org/llama.cpp:server-cuda`   | `--gpus all`                          |
| AMD (ROCm)           | `ghcr.io/ggml-org/llama.cpp:server-rocm`   | `--device /dev/kfd --device /dev/dri` |
| AMD / Intel (Vulkan) | `ghcr.io/ggml-org/llama.cpp:server-vulkan` | `--device /dev/dri`                   |
| None (CPU)           | `ghcr.io/ggml-org/llama.cpp:server`        | drop `-ngl 99` — slow, but it works   |

**Check it:** `curl http://<llm host>:8080/v1/models` lists `castcut-local`; in Castcut,
**Settings → Overview → Checks** shows the LLM and the vision model as ready.

!!! tip "Sharing the GPU with ComfyUI"
The model holds about 6–7 GB of VRAM while the container runs. On a 24 GB card that is
fine for stills; the big video tools (Copy moves, Dance, Lip-sync) free a _built-in_ LLM
automatically, but not a container — stop it (`docker stop castcut-llm`) before a long
video session if they run out of memory, or run the LLM on another machine.

### Your own LLM server

The generator calls any **OpenAI-compatible** chat completions API. Configure via `.env.local`:

| Variable                                        | Default                                    | Description                                                                                                                                                                                                                                                                         |
| ----------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LLM_API_BASE_URL`                              | `http://localhost:11434/v1`                | API base URL                                                                                                                                                                                                                                                                        |
| `LLM_API_KEY`                                   | _(empty)_                                  | Bearer token if required                                                                                                                                                                                                                                                            |
| `LLM_MODEL`                                     | `dolphin-llama3`                           | Model name                                                                                                                                                                                                                                                                          |
| `LLM_REQUEST_TIMEOUT_MS`                        | `240000`                                   | How long a language-model request waits for its answer to start before failing with a plain reason (0 = no limit). Stops Short's queue stalling when LM Studio can't load its model                                                                                                   |
| `LLM_TEMPERATURE`                               | `0.95`                                     | Sampling temperature (higher = more variation)                                                                                                                                                                                                                                      |
| `LLM_ENABLED`                                   | `true`                                     | Set `false` for template-only mode                                                                                                                                                                                                                                                  |
| `ALLOW_TEMPLATE_FALLBACK`                       | `true`                                     | Fall back if LLM is unreachable                                                                                                                                                                                                                                                     |
| `PROMPT_API_TOKEN`                              | _(empty)_                                  | Optional API bearer token for non-browser clients                                                                                                                                                                                                                                   |
| `PROMPT_TRUSTED_HOSTS`                          | _(empty)_                                  | Comma-separated hostnames the UI is opened at, for a reverse proxy that sends no `X-Forwarded-Host` (a forwarded name already counts). IP addresses and `localhost` already are same-origin.                                                                                        |
| `TRUST_PROXY_HEADERS`                           | _(auto)_                                   | Key rate limits and the login throttle on `X-Real-IP` (else the last `X-Forwarded-For` entry) when a proxy sends them; `false` ignores them (every client is one).                                                                                                                  |
| `PROMPT_NSFW_GENERATOR_ENABLED`                 | `false`                                    | Unlock Story's Sultry / Explicit / Raunchy and the adult moods on the server                                                                                                                                                                                                        |
| `NEXT_PUBLIC_PROMPT_NSFW_GENERATOR_ENABLED`     | `false`                                    | Same lockout for nav/UI (rebuild required). `next.config` copies the server flag when this is unset. Desktop installers bake both flags on. Adult stills always carry the age wording and the adult check — see [Adult content safeguards](play-guide.md#adult-content-safeguards). |
| `PROMPT_DESKTOP` / `NEXT_PUBLIC_PROMPT_DESKTOP` | `false`                                    | Set by the Tauri shell / desktop Next build. First launch opens Settings → ComfyUI connection.                                                                                                                                                                                      |
| `LLM_VISION_MODEL`                              | _(empty)_                                  | Vision-capable model for Image → Prompt, Refine critique, gallery tags, Auto-review. When unset, image checks use a vision model found in the LLM server's model list (qwen-vl, gemma3, llava…)                                                                                     |
| `LLM_WRITER_MODEL`                              | _(empty)_                                  | Model for the script writer (Write an episode, Short dialogue, script notes' rewrites). A larger instruct model writes tighter scenes than a small vision model. When unset, `LLM_MODEL`. Settings → LLM → Script writer model overrides it per browser                             |
| `LLM_EMBED_MODEL`                               | _(empty)_                                  | Optional embedding model for semantic search (`OLLAMA_EMBED_MODEL` also accepted). Settings → LLM can override per session                                                                                                                                                          |
| `LLM_IDLE_TTL_SECONDS`                          | `10`                                       | A local LLM server unloads its model after this many idle seconds and reloads it on the next request (about 11 s), so ComfyUI gets the memory back between checks: 12–16% off a Final run on 24 GB. `0` keeps it loaded. LM Studio only. While a run renders it asks for 1 hour instead, so the model stays loaded for the whole run, and unloads the model the run loaded when the last run ends — never one already loaded by hand or by another app (see [Scene → runs](guide-scene.md)). |
| `PROMPT_ENGINE`                                 | `comfyui`                                  | `comfyui` (default), `diffusers` (stills only), `fal`, `replicate`, `openai`, `gemini`, `grok`, or `runway`. Fal/Replicate/Grok/Gemini/Runway queue clips; ChatGPT and Diffusers stay stills.                                                                                       |
| `FAL_KEY`                                       | _(empty)_                                  | Fal API key when Settings → Inference engine is Fal (`FAL_API_KEY` also accepted). Browser Settings key overrides per request.                                                                                                                                                      |
| `FAL_MODEL`                                     | `fal-ai/flux/schnell`                      | Default Fal txt2img model id                                                                                                                                                                                                                                                        |
| `REPLICATE_API_TOKEN`                           | _(empty)_                                  | Replicate token when Settings → Inference engine is Replicate (`REPLICATE_API_KEY` also accepted).                                                                                                                                                                                  |
| `REPLICATE_MODEL`                               | `black-forest-labs/flux-schnell`           | Default Replicate txt2img model id                                                                                                                                                                                                                                                  |
| `OPENAI_API_KEY`                                | _(empty)_                                  | OpenAI key when Settings → Inference engine is ChatGPT / OpenAI Images.                                                                                                                                                                                                             |
| `OPENAI_MODEL`                                  | `gpt-image-2`                              | Default OpenAI image model                                                                                                                                                                                                                                                          |
| `GEMINI_API_KEY`                                | _(empty)_                                  | Gemini key when Settings → Inference engine is Google Gemini (`GOOGLE_API_KEY` also accepted).                                                                                                                                                                                      |
| `GEMINI_MODEL`                                  | `gemini-3.1-flash-image`                   | Default Gemini image model                                                                                                                                                                                                                                                          |
| `XAI_API_KEY`                                   | _(empty)_                                  | xAI key when Settings → Inference engine is Grok (`GROK_API_KEY` also accepted).                                                                                                                                                                                                    |
| `GROK_MODEL`                                    | `grok-imagine-image-2.0`                   | Default Grok Imagine model                                                                                                                                                                                                                                                          |
| `RUNWAY_API_KEY`                                | _(empty)_                                  | Runway key when Settings → Inference engine is Runway (`RUNWAYML_API_SECRET` also accepted).                                                                                                                                                                                        |
| `RUNWAY_MODEL`                                  | `gen4_image`                               | Default Runway Gen-4 image model                                                                                                                                                                                                                                                    |
| `PROMPT_API_URL`                                | _(the address an admin last signed in at)_ | Public origin for invite/reset links and email footers (pins it), and the server scheduled-batch runner (`http://127.0.0.1:47832` when unset)                                                                                                                                       |
| `PROMPT_AUTH_ENABLED`                           | `false`                                    | Enable login and feature access control. Auth-off is localhost-only; network-exposed binds fail closed without auth.                                                                                                                                                                |
| `PROMPT_ADMIN_USERNAME`                         | `admin`                                    | Default admin username (seeded on first enable)                                                                                                                                                                                                                                     |
| `PROMPT_ADMIN_PASSWORD`                         | _(empty: admin made on the sign-in page)_  | Admin password applied on start when it changes (a password changed in the app sticks until this changes). `admin` is refused at startup.                                                                                                                                           |
| `PROMPT_SESSION_SECRET`                         | _(generated in `<data>/auth`)_             | HMAC secret for session cookies. Unset: one is made on first start and kept in the data folder; startup fails closed only if it can't be written.                                                                                                                                   |
| `PROMPT_EXPOSED`                                | `false`                                    | Marks the process as network-exposed (for a server published some way the bind check cannot see). With auth off, startup fails unless `PROMPT_ALLOW_INSECURE_AUTH=1`.                                                                                                               |
| `PROMPT_ALLOW_INSECURE_AUTH`                    | `false`                                    | Emergency escape hatch only — never use on a reachable network.                                                                                                                                                                                                                     |
| `PROMPT_AUTH_DIR`                               | _(uses `PROMPT_DATA_DIR/auth`)_            | Legacy JSON import directory (`users.json`, `groups.json`, analytics). Live auth now lives in `studio.sqlite`.                                                                                                                                                                      |
| `PROMPT_DATA_DIR`                               | _(empty)_                                  | Server SQLite root (`studio.sqlite`) for `/api/storage`, auth, SMTP overlay, queue-export overlay, and `{PROMPT_DATA_DIR}/plugins` server plugin registry                                                                                                             |
| `PROMPT_PLUGIN_HMAC_SECRET`                     | _(empty)_                                  | When set, `POST /api/plugins/server` installs must send `X-Prompt-Plugin-Signature` (hex HMAC-SHA256 of the raw body / ZIP bytes)                                                                                                                                                   |
| `COLLAB_ENABLED`                                | `false`                                    | Collab (the **Live** presence bar and draft sync on Character, Compose and Refine). Off by default: no room is joined, nothing is broadcast, the bar is hidden and `/api/collab` refuses every request (403). `1` / `true` / `yes` / `on` turns it on. See [Collab](#collab).       |
| `COLLAB_REDIS_URL`                              | _(empty)_                                  | Optional Redis URL for multi-node collab SSE when `COLLAB_ENABLED` is on (requires `ioredis`; in memory when unset). Rooms are not written to `studio.sqlite`.                                                                                                                      |
| `SERVER_USER_MAINTENANCE`                       | `false`                                    | Enable `/api/maintenance/run` for per-user scheduled campaigns and export snapshots                                                                                                                                                                                                 |
| `SERVER_USER_MAINTENANCE_INTERVAL_MIN`          | `15`                                       | When `SERVER_USER_MAINTENANCE=true`, run maintenance on this interval (minutes)                                                                                                                                                                                                     |
| `SERVER_USER_MAINTENANCE_EXPORT_KEEP`           | `20`                                       | Snapshot files kept per user under `{PROMPT_DATA_DIR}/users/<id>/exports/`; oldest are deleted past this count after each export. `0` disables pruning                                                                                                                              |
| `API_RATE_LIMIT_WINDOW_MS`                      | `60000`                                    | Rate limit window (ms) for API proxy                                                                                                                                                                                                                                                |
| `API_RATE_LIMIT_MAX`                            | `120`                                      | Default max requests per window; overridable per user/group in Settings → Users                                                                                                                                                                                                     |
| `COMFYUI_API_URL`                               | `http://127.0.0.1:8188`                    | Default ComfyUI base URL                                                                                                                                                                                                                                                            |
| `CASTCUT_EXTEND_KEYFRAMES`                      | (on)                                       | `off` makes longer MiniMax-H3 clips chain their parts instead of keyframing them (see Short guide, Animate)                                                                                                                                                                           |
| `CASTCUT_NUDITY_CLASSIFIER`                     | (on)                                       | `off` stops the picture check's model from being fetched or run. Nothing is let through unread: every take it would have read counts as unread and goes to the full adult check (the vision model's look), which means more LLM work; one that check can't look at stays held. See [Adult content safeguards](play-guide.md#adult-content-safeguards). |
| `CASTCUT_E2E_PICTURE_CHECK_WORDS_ONLY` | (unset) | Test builds only: `1` reads takes by their words only, for the e2e harness (`playwright.config.ts` sets it). Ignored, with a warning in the log, unless the app was built with `NEXT_PUBLIC_PLAYWRIGHT=1`; a release build never honours it. |
| `CASTCUT_STARTUP_RESUME_DELAY_MS` | `30000` | How long after start the server picks up the work it was doing when it stopped (runs, Cut renders, the writer and the rest), so the app is answering first. 0–600000 ms; the restart e2e sets it low. |
| `CASTCUT_TEST_SEED` | (unset) | **Test only — never set it on a real install.** Any text fixes every render seed the server would otherwise roll at random (stills and clips queued with no seed, extend, lip sync, upscale, finish, dub, realism, relight, sketch, motion brush, motion seat and transfer, sound effect, music, narration, score, scene-master cuts, Phantom, Fix area, empty rooms, the scheduled batch), and a server run's take draws its blank beats from it, as the golden take test does on the page (#190). Each seed is a hash of this value, the render path and how many seeds that path has drawn since the server started, so the same script on a fresh server in the same order gets the same seeds; a reroll still gets a new one. A seed you give (a pinned seed in Advanced queue params, a same-seed redo, a seed sent with the render) still wins. Read from the server's environment only, never from a request or the page; the log warns once when it is in use. For the release test film. |
| `CASTCUT_NUDITY_MODEL_DIR`                      | `{PROMPT_DATA_DIR}/models`                 | Where an install with no shipped copy (a source install, `npm run dev`) keeps the picture check's model (`onnx-community/nsfw_image_detection-ONNX/…`, the folder name kept from earlier versions; ~87 MB, downloaded on first use from Castcut's pinned release asset `picture-check-model-1`, the same file byte for byte). For such an install with no network, copy the three files (`config.json`, `preprocessor_config.json`, `onnx/model_quantized.onnx`) there; each must match its sha256 in `src/lib/adult/nudity-model-pins.ts` (the model integrity check, on every load). Not read when `CASTCUT_NUDITY_BUNDLED_MODEL_DIR` is set; an earlier version's copy left there can be deleted. |
| `CASTCUT_NUDITY_BUNDLED_MODEL_DIR`              | _(empty; set by the Docker image and the desktop app)_ | The picture check's model that ships with the app (`castcut/nsfw_image_detection/…`, with its `LICENSE` and `NOTICE`), read-only. When set, it is the **only** copy read: never downloaded, never the data folder. A file missing from it or failing the model integrity check holds every take for the adult check, and Heal & ready says to reinstall the app (no fetch button; `POST /api/adult-classify/model` answers 409 and writes nothing). Made at build time by `npm run model:fetch` (`scripts/fetch-picture-check-model.mjs`). |
| `CASTCUT_NUDITY_BACKEND`                        | (auto)                                     | `wasm` runs the picture check on onnxruntime-web, as the Docker image does, on any install (to compare). Otherwise onnxruntime-node where it loads, WebAssembly where it does not. |
| `CASTCUT_ISOLATE_MODEL_DIR`                     | (transformers.js's own cache)              | Where the local background-removal matte keeps its model (`Xenova/modnet`, pinned commit `fa2fa546…`, ~7 MB, fetched on first use when ComfyUI has no background-removal model). Unset, the `.cache` folder inside `node_modules/@huggingface/transformers`. CI sets it to cache the model between runs. |
| `HF_ENDPOINT`                                   | `https://huggingface.co`                   | Where the local background-removal matte fetches its model from (a mirror). No longer applies to the picture check's model, which ships with the app or is downloaded from Castcut's own release asset. |
| `COMFYUI_ROOT`                                  | _(empty)_                                  | Absolute path to the ComfyUI install (same machine). Enables **Settings → ComfyUI → Model assets** curated weight downloads (image, video, audio, 3D mesh) into `models/checkpoints`, `diffusion_models`, `vae`, `text_encoders`, etc.                                              |
| `HF_TOKEN`                                      | _(empty)_                                  | Optional Hugging Face token for curated downloads (also accepts `HUGGING_FACE_HUB_TOKEN`)                                                                                                                                                                                           |
| `CIVITAI_API_TOKEN`                             | _(empty)_                                  | Optional Civitai token for gated LoRA downloads from **Settings → ComfyUI → LoRA library**                                                                                                                                                                                          |
| `TRAINER_URL`                                   | _(empty)_                                  | Escape hatch: when set, `POST /api/lora-train` start POSTs the job payload (including `datasetPath`) to this webhook instead of spawning a process                                                                                                                                  |
| `TRAINER_COMMAND`                               | _(empty)_                                  | Escape hatch: argv spawned without a shell when `TRAINER_URL` is unset (dataset/output/trigger appended; `--output` is always `{PROMPT_DATA_DIR}/lora-output/<job>/<name>.safetensors`). Wins over first-party kohya templates. **Server only:** Settings shows it read-only; a `trainerCommand` in the request is refused (400) |
| `TRAINER_KOHYA_SCRIPT`                          | _(empty)_                                  | Path to sd-scripts `train_network.py`. When URL/command are unset, start builds a first-party kohya argv (rank/steps/resolution/base) and spawns `TRAINER_PYTHON` / `python3`. **Server only:** Settings shows it read-only; a `kohyaScript` in the request is refused (400) |
| `TRAINER_PYTHON`                                | `python3`                                  | Interpreter for `TRAINER_KOHYA_SCRIPT` when the script ends in `.py` (`PYTHON` is also accepted)                                                                                                                                                                                    |
| `TRAINER_OUTPUT_DIRS` | _(empty)_ | Extra folders (absolute, separated like `PATH`) a finished LoRA may be installed from, for webhook and manual trainers that write outside `{PROMPT_DATA_DIR}/lora-output`. Anything else is not copied into `models/loras` |
| `COMFYUI_ALLOW_CLIENT_URL`                      | _(unset)_                                  | Allow clients to override the ComfyUI URL. Unset: allowed only with login off (local single-user); with login on it is refused.                                                                                                                                                     |
| `COMFYUI_ALLOWED_HOSTS`                         | _(empty)_                                  | Optional comma-separated ComfyUI host allowlist. Empty = any host (still blocks metadata). Settings extras cannot change this                                                                                                                                                       |
| `COMFYUI_POOL`                                  | _(empty)_                                  | Comma-separated ComfyUI URLs merged with Settings extras at queue time. Copy a snippet from Settings → ComfyUI cluster after Test                                                                                                                                                   |
| `COMFYUI_QUEUE_EXPORT_DIR`                      | _(empty)_                                  | Write JSON sidecars after successful queue. Settings → Automation can overlay a directory when this env is unset, inside the data folder (`PROMPT_DATA_DIR`) only; for a folder anywhere else set this env |
| `WEBHOOK_ALLOW_PRIVATE`                         | `false`                                    | Allow webhook POSTs to private/LAN URLs                                                                                                                                                                                                                                             |
| `PROMPT_EMAIL_ENABLED`                          | auto                                       | Set `true` to force email on when SMTP is configured                                                                                                                                                                                                                                |
| `PROMPT_SMTP_HOST`                              | _(empty)_                                  | SMTP server hostname                                                                                                                                                                                                                                                                |
| `PROMPT_SMTP_PORT`                              | `587`                                      | SMTP port                                                                                                                                                                                                                                                                           |
| `PROMPT_SMTP_SECURE`                            | `false`                                    | Use TLS directly (typical for port 465)                                                                                                                                                                                                                                             |
| `PROMPT_SMTP_USER`                              | _(empty)_                                  | SMTP auth username                                                                                                                                                                                                                                                                  |
| `PROMPT_SMTP_PASS`                              | _(empty)_                                  | SMTP auth password                                                                                                                                                                                                                                                                  |
| `PROMPT_EMAIL_FROM`                             | _(empty)_                                  | From header, e.g. `Castcut <noreply@example.com>`                                                                                                                                                                                                                                   |
| `PROMPT_ADMIN_EMAIL`                            | _(empty)_                                  | Fallback recipient for server batches when users have no email                                                                                                                                                                                                                      |
| `PROMPT_EMAIL_NOTIFY_BATCH`                     | `true`                                     | Send email when scheduled batches/campaigns finish                                                                                                                                                                                                                                  |
| `PROMPT_EMAIL_NOTIFY_PASSWORD`                  | `true`                                     | Send email when a password is changed                                                                                                                                                                                                                                               |
| `SERVER_SCHEDULED_BATCH`                        | `false`                                    | Headless scheduled batch (needs `PROMPT_DATA_DIR`). Browser scheduled batch on Automation is separate                                                                                                                                                                               |
| `SERVER_SCHEDULED_BATCH_INTERVAL_MIN`           | `60`                                       | Minutes between headless batch runs                                                                                                                                                                                                                                                 |
| `SERVER_SCHEDULED_BATCH_TARGET`                 | `random-scene`                             | `random-scene` or `topics`                                                                                                                                                                                                                                                          |
| `SERVER_SCHEDULED_BATCH_COUNT`                  | `3`                                        | Prompts per headless run                                                                                                                                                                                                                                                            |
| `SERVER_SCHEDULED_BATCH_QUEUE`                  | `false`                                    | Queue headless results to ComfyUI                                                                                                                                                                                                                                                   |

**Which LLM sees adult and held pictures.** The adult check always runs on the server's own LLM: `LLM_API_BASE_URL` with `LLM_API_KEY` and `LLM_VISION_MODEL` (or a vision model found on that server), or the built-in LLM while it is on. A hosted provider, key or vision model picked in the browser (Settings → LLM: OpenRouter, Groq) is never used for it. A picture held for the check — pending, withheld or a stored *unchecked* — is only ever sent to that same server LLM: when the browser has picked OpenRouter or Groq, every other check that looks at a picture (Auto-review, outfit, marks, shoes, room, pose and realism, clip drift, the film check's text read, Gallery tags, Image → Prompt, Refine, the vision scans) asks about a held picture on the server's LLM instead. Ordinary pictures still go to the provider picked in the browser.

!!! warning "A cloud LLM here receives adult pictures"
    The server's LLM is whatever `LLM_API_BASE_URL` names (default `http://localhost:11434/v1`, a local Ollama), unless the built-in LLM is on. If it names a cloud service — OpenAI (`https://api.openai.com/v1`), Google Gemini's OpenAI-compatible endpoint, xAI Grok, OpenRouter, Groq or any other hosted API — every adult still, clip frame and held picture the checks look at is sent to that service. Keep it on a local server (the built-in LLM, LM Studio, Ollama, llama.cpp) if pictures must stay on your machines.


**Settings overlays:** SMTP (`GET`/`POST /api/settings/email`) and queue-export dir (`/api/settings/queue-export`) persist in SQLite when `PROMPT_DATA_DIR` is set. Without it, SMTP is kept in memory until restart. Env values remain the fallback. Passwords are never returned to the browser.

**Invite and password reset:** With auth and SMTP enabled, admins send `POST /api/auth/invite` from Settings → Users. Users request `POST /api/email/forgot-password` and complete `POST /api/auth/reset-password`. Links are `{PROMPT_API_URL}/login?reset=…` and expire in **1 hour**. Tokens live in SQLite (`password_reset_tokens`).

**Queue interrupt:** `POST /api/comfyui/interrupt` forwards an interrupt to ComfyUI (also available on the Queue page, which asks first: it names the running job, says its progress is lost and what a going run does next, and counts the waiting jobs that carry on, Castcut's and those it didn't start; with nothing rendering it says so, with only Close). With several ComfyUIs (a pool), the button stops the job on whichever one is rendering it: the question names the machine (host:port); with two or more rendering it lists each running job with its machine and you pick; a machine that doesn't answer is said, and nothing there is stopped. The button shows only when a ComfyUI that answered is rendering a job. The Queue strip's count is a total; with more than one ComfyUI, each machine's share shows on hover or tap.

**ComfyUI restart:** `POST /api/comfyui/restart` asks ComfyUI-Manager to reboot (`/api/manager/reboot` or `/manager/reboot`). Vanilla ComfyUI has no restart API — without Manager the route returns HTTP 501. Also on Queue and Settings → Connection / LoRA library.

**LoRA search:** `GET /api/comfyui/loras/search?q=…` queries Civitai server-side. `POST /api/comfyui/loras/download` with `{ versionId }` writes into `COMFYUI_ROOT/models/loras`. The browser never supplies download URLs.

**LoRA train (kohya / sd-scripts):** Admin `GET`/`POST /api/lora-train` owns the loop. Cast **Export → Train** (and Gallery dataset export) can write image+caption pairs under `{PROMPT_DATA_DIR}/lora-datasets/…` via `action=export-dataset`, then `action=start` always accepts `datasetPath`. Job records persist in SQLite (`kv` key `lora-train-jobs`) so Settings polling survives restart. Priority: `TRAINER_URL` → `TRAINER_COMMAND` → first-party kohya template (`TRAINER_KOHYA_SCRIPT` + Settings template/rank/steps/resolution/base) → manual job. The trainer command and the kohya script come only from the server's env (`TRAINER_COMMAND`, `TRAINER_KOHYA_SCRIPT`): Settings shows them read-only, and a `start` request that still sends `trainerCommand` or `kohyaScript` is refused with a 400 asking to set them on the server. A command or script typed into Settings by an earlier version is no longer used; Settings shows it so it can be copied into the env. Stdout progress is parsed from kohya/tqdm lines. On complete, Studio copies `.safetensors` into `COMFYUI_ROOT/models/loras` — only from `{PROMPT_DATA_DIR}/lora-output` (relative output paths are taken from there) or a `TRAINER_OUTPUT_DIRS` folder, and never over a different LoRA with the same name (the job is left in error with the reason; the same file again counts as installed). Once installed, it registers a library entry (client persists), and can pin + auto-queue validation from prefs. Only `.safetensors` files are copied, and `start` and `progress` refuse an output path outside those folders (400).

**Engine addresses:** the server contacts only the ComfyUI and Diffusers addresses it is configured with: `COMFYUI_API_URL` (or the built-in `http://127.0.0.1:8188` when unset), every `COMFYUI_POOL` member, `DIFFUSERS_API_URL` (or `http://127.0.0.1:8190`), and addresses saved through Settings. A ComfyUI address typed in Settings → ComfyUI, added to the cluster list or picked from **Find ComfyUI**, and a Diffusers address typed in Settings → Inference engine, is saved on the server when you leave the field (`/api/engine-addresses`: same-origin only, admin only with sign-in on; kept in `PROMPT_DATA_DIR`, else until restart). Any other address in a request (`comfyUrl` in a link, a page's runtime `apiUrl`, `engineUrl`) is refused with HTTP 400 and `code: "address_not_configured"`, and is not contacted; pool extras and a preferred host that are not configured are left out. Addresses compare by scheme, host and port (`localhost` = `127.0.0.1` = `[::1]`) and path prefix. A per-user ComfyUI URL (Profile, Users) must be one of the configured addresses. The LoRA trainer webhook works the same way: `TRAINER_URL`, else a trainer URL typed in Settings → ComfyUI → LoRA train loop, saved on the server when you leave the field (kind `trainer`); a `trainerUrl` sent with `action=start` that is neither is refused with HTTP 400 before a job is recorded.

**Other server downloads:** a server plugin installed from a URL is downloaded from a public host only (no private, loopback or link-local address; each redirect hop is checked the same way, at most 5), up to 8 MB. Runway and Luma results are downloaded only from those providers' own hosts (each redirect hop checked, every address public), up to 1 GB. These downloads, webhook dispatch, and the server's fetches of shot and picture URLs look a host up once and connect to the address that was checked. The server fetches its own paths (`/api/…`, `/media/…`) from `PROMPT_API_URL`, else `http://127.0.0.1:$PORT`, never from the host a request's `Host` header names.

**Second GPU probe:** `POST /api/comfyui/probe` with `{ "url": "http://…" }`. Fetches the host only after allowlist checks and only when it is a configured address (add it to the cluster list first). An allowlist miss returns HTTP 400 with `code: "allowlist"`, an unconfigured address `code: "address_not_configured"`; neither contacts the host.

**Webhooks → email:** Outbound webhooks fire on job completion/error. When signed in with batch email notifications enabled, the gallery client also batches completion emails via `POST /api/email/jobs-completed` (debounced ~8s). Server scheduled batches use `POST /api/email/batch-completed`.

### Collab {#collab}

Collab is a server setting, **off unless `COLLAB_ENABLED` is set** (since 2026-12-10). Off, no
page joins a room or sends a draft, the presence bar is hidden, and `/api/collab` refuses every
connection and request.

On, the server decides the room; a page only names the project it asks for:

- **No project:** the account's own room. The same account's tabs and devices sync; no other
  account can read or write it. There is no shared "default" room.
- **A shared project** (Settings → Users → Shared projects): its room is open only to accounts in
  one of the project's groups. Anyone else, and any id that isn't a shared project, is refused
  (403), so room ids can't be guessed into.
- **Presence:** the name shown is the signed-in account's username, and the presence id is issued
  by the server for that account and room; a page can't set either.
- **Drafts:** a draft that names a held, pending or withheld picture (a Gallery picture handed to
  Refine or Compose, or a picture address in its text) is dropped on the server, whole, using the
  Gallery's adult-check records. The server keeps the details it already had of a
  held take but never reads them back, so text from one that names no picture isn't recognised.
- **Sign-in off:** there is one local user, so there is one room for the whole install: every tab
  and device that can reach the server shares it, and project rooms are refused. The presence
  name is "This install".

Rooms live in memory (or Redis with `COLLAB_REDIS_URL`) and are gone after a restart. Rooms kept
in `studio.sqlite` by earlier versions (`collab_rooms`) are left as they are and never read.

Known limits:

- Text copied from a held picture that names no picture, and whose source picture the page
  didn't send, isn't recognised.
- After Refine or Compose is reloaded, its saved prompt is sent without its source picture.

### Ollama (local, uncensored)

```bash
ollama pull dolphin-llama3
```

```env
LLM_API_BASE_URL=http://localhost:11434/v1
LLM_MODEL=dolphin-llama3
```
