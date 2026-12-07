---
title: Castcut — local AI filmmaking with ComfyUI
description: Castcut is a free, local-first filmmaking workbench for ComfyUI. Create characters who stay themselves, write or plan the story, direct each shot, keep the best takes and cut the film.
hide:
  - navigation
  - toc
---

<div class="cc-hero" markdown="0">
  <div class="cc-hero__text">
    <p class="cc-eyebrow">Free and open source · runs on your own GPU</p>
    <h1 class="cc-hero__title">Make films with characters who stay themselves.</h1>
    <p class="cc-hero__lead">
      Castcut is a local-first filmmaking workbench for ComfyUI. Create a cast, write or plan the
      story, direct every shot, keep the best takes and cut the finished film, all in one app,
      with the same face, clothes and rooms in every frame.
    </p>
    <div class="cc-hero__actions">
      <a class="cc-btn cc-btn--primary" href="install/">Get started</a>
      <a class="cc-btn" href="https://github.com/doodersrage/castcut/releases/latest">Download</a>
      <a class="cc-btn cc-btn--ghost" href="https://github.com/doodersrage/castcut">View on GitHub</a>
    </div>
    <ul class="cc-hero__meta">
      <li>macOS · Windows · Linux</li>
      <li>Docker image</li>
      <li>MIT licence</li>
    </ul>
  </div>
  <figure class="cc-hero__shot">
    <img src="screenshots/day.png" alt="Castcut's Short page: four stills of one character, from a café in the morning to a rooftop at night" width="1440" height="900">
  </figure>
</div>

<section class="cc-section" markdown="1">

## From an idea to a finished cut { .cc-section__title }

<p class="cc-section__lead">Each step is its own page in the app. Start anywhere: a character, a short, or a script you already have.</p>

<div class="cc-flow" markdown="1">

1. **Cast**
   Create a character once: a face plate, traits, a voice, their home and workplace.
2. **Outfit**
   Dress them from a kit, your own photo or words, and edit any piece.
3. **Short**
   Plan a short as moments, each a still, then a clip, with lines spoken in their voice.
4. **Script**
   Import a screenplay or write one with the LLM, plan its shots and render them in a run.
5. **Shot**
   Direct one shot exactly: place, beat, pose, camera. Render takes and keep the best.
6. **Cut**
   Order, trim, colour, score, subtitle and narrate, then export the film.

</div>

[Story](guide-story.md) lets you play a film scene by scene, picking what happens next, and
[Film Director](guide-director.md) shows the whole production at a glance.

</section>

<section class="cc-section" markdown="1">

## What you can make { .cc-section__title }

<div class="grid cards" markdown="1">

-   :material-account-star-outline:{ .lg .middle } __Characters that stay themselves__

    ---

    One Cast plate, one dressed plate per outfit and the Cast's own places carry through every
    still and clip. Face, marks and outfit are checked on every take.

    [:octicons-arrow-right-24: Cast](guide-cast.md)

-   :material-script-text-outline:{ .lg .middle } __Scripts and whole episodes__

    ---

    Write a half-hour episode from a premise, or import Fountain or plain text, then let a run
    render every shot on the server, keeping the best take by its checks.

    [:octicons-arrow-right-24: Script](guide-script.md)

-   :material-movie-open-outline:{ .lg .middle } __A real edit__

    ---

    Timeline trims, J / K / L, colour and LUTs, scopes, a transcript to edit from, music by
    scene, subtitles, ProRes masters, and Content Credentials on the export.

    [:octicons-arrow-right-24: Cut a film](guide-film.md)

-   :material-account-voice:{ .lg .middle } __Voices and lip-sync__

    ---

    Each Cast member keeps a voice. Lines are directed from the script, read and lip-synced,
    with an optional fast voice engine beside ComfyUI.

    [:octicons-arrow-right-24: Short](guide-day.md)

-   :material-human-handsup:{ .lg .middle } __Poses and camera__

    ---

    A 3D pose editor, poses read from a photo, and one Camera row (height, direction, shot,
    lens) on every moment, beat and shot.

    [:octicons-arrow-right-24: Shot](guide-scene.md)

-   :material-auto-fix:{ .lg .middle } __Finishing tools__

    ---

    Sharpen and smooth, copy moves from a video, dance to music, relight, restyle, remove or
    replace, and the motion brush, on any still or clip.

    [:octicons-arrow-right-24: Finishing tools](finishing-tools.md)

</div>

</section>

<section class="cc-section" markdown="1">

## A look inside { .cc-section__title }

<div class="cc-gallery" markdown="0">
  <figure>
    <img src="screenshots/cut.png" alt="Cut: the monitor, the shot list and the timeline" loading="lazy" width="1440" height="900">
    <figcaption><strong>Cut</strong> Watch the film, arrange the shots, set sound and titles, then export.</figcaption>
  </figure>
  <figure>
    <img src="screenshots/cast.png" alt="Cast: one character's appearance traits" loading="lazy" width="1440" height="900">
    <figcaption><strong>Cast</strong> Each character's look, plates, voice and places, used in every picture.</figcaption>
  </figure>
  <figure>
    <img src="screenshots/story.png" alt="Story: a reel of scenes picked one at a time" loading="lazy" width="1440" height="900">
    <figcaption><strong>Story</strong> Pick what happens next. Each scene becomes a still, then a clip.</figcaption>
  </figure>
  <figure>
    <img src="screenshots/pose-editor.png" alt="The 3D pose editor over a character's picture, with the camera panel" loading="lazy" width="1440" height="900">
    <figcaption><strong>Pose editor</strong> Drag a hand or a foot, start from a quick pose, set the camera.</figcaption>
  </figure>
</div>

</section>

<section class="cc-section cc-section--split" markdown="1">

<div markdown="1">

## Built for long work { .cc-section__title }

- **Local-first.** Projects and media stay on your machine or your own server unless you
  choose an outside service.
- **Runs keep going without you.** Runs, clips and film renders happen on the server: close
  the page, restart the app, and they pick up where they were.
- **Checks you can trust.** A take whose checks couldn't run is marked *Unchecked*, never
  passed silently. You choose the takes, or let an episode run keep the best and list the rest.
- **Provenance.** Every take shows how it was made: the engine, prompt, settings and
  references. Films rendered on the server are signed with Content Credentials (C2PA) as
  made with AI.

</div>

<div markdown="1">

## Get going { .cc-section__title }

| You have… | Start here |
| --- | --- |
| Nothing installed yet | [Install](install.md) |
| Castcut running | [Your first film](first-film.md), about ten minutes |
| A tool that needs a model | [Models](models.md) |
| Something not working | [Troubleshooting](troubleshooting.md) |
| A server to run | [Operator guide](operator.md) |

</div>

</section>

!!! tip "Stuck on setup?"
    **Settings → Overview → Heal & ready** checks ComfyUI, installs missing node packs and
    turns on the workflows. Run it first, and again whenever something looks off.
