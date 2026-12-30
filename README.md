<p align="center">
  <img src="docs/assets/brand-mark.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Castcut</h1>

<p align="center">
  <b>Local AI filmmaking with ComfyUI.</b><br>
  Characters who stay themselves, from the first still to the final cut.
</p>

<p align="center">
  <a href="https://github.com/doodersrage/castcut/actions/workflows/ci.yml"><img src="https://github.com/doodersrage/castcut/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/doodersrage/castcut/releases"><img src="https://img.shields.io/github/v/release/doodersrage/castcut" alt="Latest release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/doodersrage/castcut" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://doodersrage.github.io/castcut/"><b>Documentation</b></a> ·
  <a href="https://doodersrage.github.io/castcut/install/">Install</a> ·
  <a href="https://doodersrage.github.io/castcut/first-film/">Your first film</a> ·
  <a href="https://github.com/doodersrage/castcut/releases/latest">Download</a>
</p>

![Castcut's Short page: four stills of one character, from a café in the morning to a rooftop at night](docs/screenshots/day.png)

## About

Castcut is a free, open-source filmmaking workbench that runs on your own computer, with
[ComfyUI](https://github.com/comfyanonymous/ComfyUI) rendering the pictures and clips. Create a
character once and Castcut keeps their face, clothes, places and voice through the whole film:
plan a short or write a script, direct each shot, keep the best takes, then cut, score, subtitle
and export the film in the same app.

- **Local-first.** Projects and media stay on your machine or your own server unless you choose
  an outside service.
- **Made for films, not single pictures.** Characters, places, scripts, takes and the edit are
  kept together, and every take records how it was made.
- **You stay in charge.** Checks point out likely problems and say so when they couldn't run.
  You pick the takes, or let a run keep the best and list the ones it wasn't sure of.

## How it works

| Step | What you do |
| --- | --- |
| **Cast** | Create a character once: a face close-up, traits, marks, a voice, their home and workplace. |
| **Outfit** | Dress them from a kit, your own photo or words. Edit a piece ("make it red", "a lower heel"). |
| **Short** | Plan a short as moments. Each becomes a still, then a clip. Give a moment a line and it's spoken, lip-synced, in the character's voice. |
| **Script** | Import a screenplay (Fountain or plain text) or write one from a premise with the LLM. Cast the parts, plan each scene's shots, and render them in a run. |
| **Shot** | Direct one shot exactly: place, beat, line, pose and camera. Render takes, keep the best, make it move. |
| **Cut** | Order and trim the shots, then colour, score, subtitle, narrate and title the film, and export it. |

**Story** plays a film scene by scene: the LLM offers four next scenes and you pick one or write
your own. **Film Director** shows the whole production at a glance: what's done, what's next, and
every run with its log.

## Highlights

**Writing and planning**
- Write a half-hour episode from a premise, with a story bible the writer reads before every scene.
- Table reads, running time, an editor's notes, coverage per scene, storyboards and call sheets.

**Shooting**
- One face, one dressed plate per outfit and the Cast's own places carry through every take. Set a
  photo of a real room and stills set there are built around it.
- A 3D pose editor (or a pose read from a photo) and one camera row (height, direction, shot,
  lens) on every moment, beat and shot.
- **Runs** render a script's shots on the server, so you can close the page or restart the app.
  An episode run keeps the best take by its checks, redoes the ones that fail, can animate each
  kept take, and lists the few it wasn't sure of.

**Editing and finishing**
- A timeline with slip and roll trims, J / K / L, takes auditioned in place, and a transcript you
  can edit the film from.
- Colour correction, LUTs, shot matching and scopes. Every film is delivered as Rec. 709.
- Music by scene, score generation, foley suggestions, narration and lines read in each speaker's
  voice, loudness to target, subtitles and dubbing.
- A render queue with ProRes masters, chapters and stems, long films rendered in pieces, and
  Content Credentials (C2PA) on films rendered on the server.
- Finishing tools on any still or clip: sharpen and smooth, make more realistic, copy moves from a
  video, direct a move, dance to music, lip-sync to a recording, relight, sketch over, restyle,
  remove or replace, and the motion brush.

## Screenshots

| | |
| --- | --- |
| ![Cut: the monitor, the shot list and the timeline](docs/screenshots/cut.png) | ![Film: the film so far, its lead and the steps](docs/screenshots/film.png) |
| **Cut**: watch the film, arrange the shots, set sound and titles, then export. | **Film**: your film so far, its lead, and the steps. |
| ![Story: a reel of scenes picked one at a time](docs/screenshots/story.png) | ![Cast: one character's appearance traits](docs/screenshots/cast.png) |
| **Story**: pick what happens next. Each scene becomes a still, then a clip. | **Cast**: each character's look, plates, voice and places, used in every picture. |

<p align="center">
  <img src="docs/screenshots/phone-day.png" alt="Short on a phone" width="240">
  &nbsp;&nbsp;
  <img src="docs/screenshots/phone-scene.png" alt="A shot and its takes on a phone" width="240">
  &nbsp;&nbsp;
  <img src="docs/screenshots/pose-editor.png" alt="The 3D pose editor with the camera panel" width="420">
</p>
<p align="center">The same film workflow on a phone (<code>/m</code>), and the 3D pose editor.</p>

## Install

**What you need:** a GPU with 24 GB for the full set of tools (12–16 GB runs stills and short
clips), ComfyUI on this machine or your network, and about 100 GB of disk for the common models.
See [Models](https://doodersrage.github.io/castcut/models/) for what each tool needs.

| Option | How |
| --- | --- |
| **Desktop app** | [GitHub Releases](https://github.com/doodersrage/castcut/releases/latest): macOS `.dmg`, Windows `.exe`, Linux `.deb` (recommended) or `.AppImage` |
| **Docker** | `docker pull ghcr.io/doodersrage/castcut:latest`, or `cd docker && cp .env.example .env && docker compose up -d --build` ([Configuration](docs/configuration.md)) |
| **From source** | Node.js 24+, then the steps below |

```bash
git clone https://github.com/doodersrage/castcut.git
cd castcut
npm ci
cp .env.example .env.local   # set COMFYUI_API_URL
npm run dev
```

Open [http://localhost:47832](http://localhost:47832), then:

1. **Settings → Overview → Heal & ready** installs the node packs and turns on the workflows.
2. **Settings → LLM → Built-in LLM** sets up the language and vision model in one click (or point
   it at LM Studio or Ollama). Keep the vision model available: pictures and clips are checked with
   it before they can be exported, shared or backed up, and wait without it.
3. **Settings → ComfyUI → Models** installs a still engine and LTX-2.5.
4. **Film → Make a starter film.**

Running a server for others (a second GPU, a new machine, users)? See the
[Operator guide](docs/operator.md).

## Engines

| Job | Engines |
| --- | --- |
| **Stills** | Qwen-Image 2.1 Turbo (the default when installed), Qwen-Image-2512 / Qwen-Image-Edit 2511, Qwen-Image 2.1 Noct-Q / Noct-Q Fast, Qwen Rapid AIO, Bria Fibo 2.0 Edit Turbo, FLUX.2 Klein |
| **Clips** | LTX-2.5 (talking clips, sound), MiniMax-H3 (longer clips, two people), WAN 2.2 Rapid AIO, Wan 2.1 Phantom |
| **Finishing** | SeedVR2, RIFE, WAN 2.2 T2V low-noise 14B, Wan Animate 2, Wan-Dancer, InfiniteTalk, Qwen-Edit Relight, WAN 2.2 Fun VACE, WAN-Move |
| **Music and sound** | ACE-Step 1.5, LTX-2.5 |
| **Voice** | Each Cast member's kept voice; the optional voice engine (Qwen3-TTS) reads a line in a second or two |
| **Language and vision** | Built-in llama.cpp, LM Studio, Ollama, or a hosted provider |

Optional: the [Diffusers engine](https://github.com/doodersrage/castcut-diffusers) and cloud
engines (Fal, Replicate, ChatGPT, Gemini, Grok, Runway, Luma) for the single-shot tools.

## Documentation

The full documentation is at **[doodersrage.github.io/castcut](https://doodersrage.github.io/castcut/)**.

| | |
| --- | --- |
| **Get started** | [Install](https://doodersrage.github.io/castcut/install/) · [Your first film](https://doodersrage.github.io/castcut/first-film/) · [Models](https://doodersrage.github.io/castcut/models/) |
| **Guides** | [Cast](https://doodersrage.github.io/castcut/guide-cast/) · [Short](https://doodersrage.github.io/castcut/guide-day/) · [Script](https://doodersrage.github.io/castcut/guide-script/) · [Shot](https://doodersrage.github.io/castcut/guide-scene/) · [Cut a film](https://doodersrage.github.io/castcut/guide-film/) · [Make an episode](https://doodersrage.github.io/castcut/guide-episode/) · [Finishing tools](https://doodersrage.github.io/castcut/finishing-tools/) |
| **Help** | [Troubleshooting](https://doodersrage.github.io/castcut/troubleshooting/) · [Known limitations](https://doodersrage.github.io/castcut/limitations/) |
| **ComfyUI and the API** | [Workflow takeover](docs/workflow-takeover.md) · [Castcut nodes](docs/castcut-nodes.md) · [HTTP API](docs/http-api.md) (live catalog: `GET /api`) |
| **Contributors** | [Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Releases](docs/releasing.md) · [Changelog](CHANGELOG.md) |

To browse the docs locally: `pip install -r docs/requirements-docs.txt && npm run docs:serve`,
then open [http://127.0.0.1:8000](http://127.0.0.1:8000).

## Project history

Castcut was first released as Prompt Studio (`llm-prompt-studio`). The classic prompt and image
tools, without the film workflow, live on as
[**Prompt Studio**](https://github.com/doodersrage/prompt-studio), built on the shared core package
[`prompt-studio-core`](https://www.npmjs.com/package/prompt-studio-core).

## Development

Built solo. Claude (Cursor / Claude Code) helped mostly with tests and CI — architecture,
product direction, and the bulk of implementation are mine. Noted here upfront rather than
left for someone to dig out of the branch history.

## License

[MIT](./LICENSE) © 2026 Robert McDowell. Third-party model weights you download (e.g. via Hugging Face) remain under their own licenses. The picture check's model that ships with the app is Falconsai's *nsfw_image_detection* (Apache-2.0), converted to ONNX by the Castcut project — see its [LICENSE](models/picture-check/castcut/nsfw_image_detection/LICENSE) and [NOTICE](models/picture-check/castcut/nsfw_image_detection/NOTICE). Short and Story's real-world reference poses are skeletons only — read from openly licensed photos (CC0, public domain, CC BY, CC BY-SA), projected from the CMU Graphics Lab Motion Capture Database, or mapped from the COCO 2017 person keypoint annotations; no photo ships with the app. See [the pose reference credits](docs/pose-reference-credits.md); the harvesters are in [scripts/pose-refs](scripts/pose-refs/README.md). The 3D pose editor's bodies are Blender Studio's *Human Base Meshes* (CC0), rigged for Castcut — see [public/pose-3d/LICENSE.md](public/pose-3d/LICENSE.md).
