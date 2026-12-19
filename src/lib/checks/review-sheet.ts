/**
 * The blind review sheet for a review set (#111): one local HTML page a reviewer opens from disk.
 * Each take: Good or Reject, a reason tap on a reject (pose, outfit, colour, place, body, hands,
 * other), then — only once that verdict is locked — the checks' findings on it, each right or
 * wrong. Nothing the checks found shows before the verdict, and a locked verdict can't be changed
 * after the findings are seen. Answers are kept in the browser (localStorage, this page only);
 * Done gives one line to paste back (review-set.ts parseSheetAnswers). Pure: returns the page.
 */
import { SHEET_REASONS } from './review-set';

/** The page's localStorage key prefix: `castcut-review-sheet:<set>:<reviewer>`. */
export const REVIEW_SHEET_KEY_PREFIX = 'castcut-review-sheet:';

export type ReviewSheetTake = {
  promptId: string;
  /** The picture, relative to the sheet (e.g. `images/<promptId>.png`). */
  image: string;
  findings: { id: string; label: string }[];
};

const REASON_LABELS: Record<(typeof SHEET_REASONS)[number], string> = {
  pose: 'Pose',
  outfit: 'Outfit',
  colour: 'Colour',
  place: 'Place',
  body: 'Body',
  hands: 'Hands',
  other: 'Other',
};

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function base64(value: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The sheet's page. Findings are carried base64-encoded so a glance at the page's source doesn't
 * show them; a reviewer (an agent too) works through the page, never the file's text.
 */
export function reviewSheetHtml(input: { set: string; takes: readonly ReviewSheetTake[] }): string {
  const data = input.takes.map(take => ({
    id: take.promptId,
    image: take.image,
    f: base64(JSON.stringify(take.findings)),
  }));
  const payload = JSON.stringify({
    set: input.set,
    keyPrefix: REVIEW_SHEET_KEY_PREFIX,
    reasons: SHEET_REASONS.map(id => ({ id, label: REASON_LABELS[id] })),
    takes: data,
  }).replace(/</g, '\\u003c');
  const title = escapeHtml(`Review sheet: ${input.set}`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: dark; font-family: system-ui, sans-serif; }
  body { margin: 0; background: #111; color: #eee; }
  header { display: flex; gap: 1rem; align-items: center; padding: .6rem 1rem; background: #1b1b1b; flex-wrap: wrap; }
  main { display: grid; grid-template-columns: minmax(0, 1fr) 22rem; gap: 1rem; padding: 1rem; }
  .picture { display: flex; justify-content: center; align-items: flex-start; }
  .picture img { max-width: 100%; max-height: calc(100vh - 6rem); object-fit: contain; background: #000; }
  aside { display: flex; flex-direction: column; gap: .8rem; }
  button { font: inherit; padding: .5rem .8rem; border-radius: .4rem; border: 1px solid #555; background: #222; color: #eee; cursor: pointer; }
  button[aria-pressed="true"] { background: #2d6cdf; border-color: #2d6cdf; }
  button:focus-visible { outline: 2px solid #ffd54a; outline-offset: 2px; }
  button:disabled { opacity: .45; cursor: default; }
  .row { display: flex; gap: .5rem; flex-wrap: wrap; }
  fieldset { border: 1px solid #333; border-radius: .4rem; }
  .finding { display: flex; flex-direction: column; gap: .3rem; padding: .4rem 0; border-top: 1px solid #333; }
  textarea { width: 100%; min-height: 5rem; font-family: ui-monospace, monospace; }
  .muted { color: #aaa; font-size: .9rem; }
</style>
</head>
<body>
<header>
  <strong>${title}</strong>
  <label>Reviewer <input id="reviewer" size="12" autocomplete="off"></label>
  <span id="progress" aria-live="polite"></span>
  <button id="prev" type="button">Previous</button>
  <button id="next" type="button">Next</button>
  <button id="done" type="button">Done</button>
</header>
<main>
  <div class="picture"><img id="picture" alt="The take to review"></div>
  <aside>
    <fieldset>
      <legend>1. The take</legend>
      <div class="row">
        <button id="good" type="button" aria-pressed="false">Good (G)</button>
        <button id="reject" type="button" aria-pressed="false">Reject (R)</button>
      </div>
    </fieldset>
    <fieldset id="reasons-box">
      <legend>2. Why rejected (tap any; 1–7)</legend>
      <div class="row" id="reasons"></div>
    </fieldset>
    <button id="lock" type="button">Lock verdict, show findings (Enter)</button>
    <fieldset id="findings-box" hidden>
      <legend>3. What the checks found</legend>
      <div id="findings"></div>
    </fieldset>
    <p class="muted" id="hint"></p>
  </aside>
</main>
<dialog id="done-dialog">
  <p>Copy this one line and send it back:</p>
  <textarea id="done-line" readonly></textarea>
  <div class="row"><button id="copy" type="button">Copy</button><button id="close" type="button">Close</button></div>
</dialog>
<script id="sheet-data" type="application/json">${payload}</script>
<script>
(() => {
  const data = JSON.parse(document.getElementById('sheet-data').textContent);
  const $ = id => document.getElementById(id);
  const reviewerInput = $('reviewer');
  reviewerInput.value = localStorage.getItem(data.keyPrefix + 'last-reviewer') || '';
  let answers = {};
  let at = 0;
  const key = () => data.keyPrefix + data.set + ':' + (reviewerInput.value.trim() || 'unnamed');
  const load = () => {
    try { answers = JSON.parse(localStorage.getItem(key()) || '{}') || {}; } catch { answers = {}; }
    const first = data.takes.findIndex(take => !answers[take.id] || !answers[take.id].locked);
    at = first < 0 ? 0 : first;
  };
  const save = () => {
    localStorage.setItem(key(), JSON.stringify(answers));
    localStorage.setItem(data.keyPrefix + 'last-reviewer', reviewerInput.value.trim());
  };
  const findingsOf = take => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(take.f), c => c.charCodeAt(0))));
  const reasonButtons = data.reasons.map((reason, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = reason.label + ' (' + (index + 1) + ')';
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => toggleReason(reason.id));
    $('reasons').appendChild(button);
    return button;
  });
  const current = () => data.takes[at];
  const answer = () => (answers[current().id] ||= { verdict: null, reasons: [], findings: {} });
  const render = () => {
    const take = current();
    const a = answers[take.id] || { verdict: null, reasons: [], findings: {} };
    $('picture').src = take.image;
    const done = data.takes.filter(t => answers[t.id] && answers[t.id].locked).length;
    $('progress').textContent = 'Take ' + (at + 1) + ' of ' + data.takes.length + ' · ' + done + ' done';
    $('good').setAttribute('aria-pressed', String(a.verdict === 'good'));
    $('reject').setAttribute('aria-pressed', String(a.verdict === 'reject'));
    $('good').disabled = $('reject').disabled = Boolean(a.locked);
    data.reasons.forEach((reason, index) => {
      reasonButtons[index].setAttribute('aria-pressed', String(a.reasons.includes(reason.id)));
      reasonButtons[index].disabled = Boolean(a.locked) || a.verdict !== 'reject';
    });
    $('lock').disabled = Boolean(a.locked) || !a.verdict || (a.verdict === 'reject' && !a.reasons.length);
    const box = $('findings');
    box.textContent = '';
    $('findings-box').hidden = !a.locked;
    if (a.locked) {
      const found = findingsOf(take);
      if (!found.length) box.textContent = 'No check flagged this take.';
      for (const finding of found) {
        const row = document.createElement('div');
        row.className = 'finding';
        const label = document.createElement('span');
        label.textContent = finding.label;
        row.appendChild(label);
        const buttons = document.createElement('div');
        buttons.className = 'row';
        for (const [value, text] of [['right', 'Right'], ['wrong', 'Wrong']]) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = text;
          button.setAttribute('aria-pressed', String(a.findings[finding.id] === value));
          button.addEventListener('click', () => { answer().findings[finding.id] = value; save(); render(); });
          buttons.appendChild(button);
        }
        row.appendChild(buttons);
        box.appendChild(row);
      }
    }
    $('hint').textContent = a.locked ? 'Mark each finding, then Next (N).' : 'Judge the picture first: the findings show after you lock it.';
    $('prev').disabled = at === 0;
    $('next').disabled = at === data.takes.length - 1;
  };
  const setVerdict = verdict => {
    const a = answer();
    if (a.locked) return;
    a.verdict = verdict;
    if (verdict === 'good') a.reasons = [];
    save(); render();
  };
  const toggleReason = id => {
    const a = answer();
    if (a.locked || a.verdict !== 'reject') return;
    a.reasons = a.reasons.includes(id) ? a.reasons.filter(r => r !== id) : [...a.reasons, id];
    save(); render();
  };
  const lock = () => {
    const a = answer();
    if (a.locked || !a.verdict || (a.verdict === 'reject' && !a.reasons.length)) return;
    a.locked = true;
    save(); render();
  };
  const go = step => { at = Math.min(data.takes.length - 1, Math.max(0, at + step)); render(); };
  const doneLine = () => {
    const takes = {};
    for (const take of data.takes) {
      const a = answers[take.id];
      if (!a || !a.locked) continue;
      takes[take.id] = { verdict: a.verdict, ...(a.reasons.length ? { reasons: a.reasons } : {}), ...(Object.keys(a.findings).length ? { findings: a.findings } : {}) };
    }
    return JSON.stringify({ set: data.set, reviewer: reviewerInput.value.trim() || 'unnamed', takes });
  };
  $('good').addEventListener('click', () => setVerdict('good'));
  $('reject').addEventListener('click', () => setVerdict('reject'));
  $('lock').addEventListener('click', lock);
  $('prev').addEventListener('click', () => go(-1));
  $('next').addEventListener('click', () => go(1));
  $('done').addEventListener('click', () => { $('done-line').value = doneLine(); $('done-dialog').showModal(); $('done-line').select(); });
  $('copy').addEventListener('click', () => { $('done-line').select(); navigator.clipboard?.writeText($('done-line').value).catch(() => {}); });
  $('close').addEventListener('click', () => $('done-dialog').close());
  reviewerInput.addEventListener('change', () => { load(); render(); });
  document.addEventListener('keydown', event => {
    if (event.target === reviewerInput || $('done-dialog').open || event.ctrlKey || event.metaKey || event.altKey) return;
    const k = event.key.toLowerCase();
    if (k === 'g') setVerdict('good');
    else if (k === 'r') setVerdict('reject');
    else if (k === 'enter') lock();
    else if (k === 'n' || k === 'arrowright') go(1);
    else if (k === 'p' || k === 'arrowleft') go(-1);
    else if (/^[1-9]$/.test(k) && data.reasons[Number(k) - 1]) toggleReason(data.reasons[Number(k) - 1].id);
    else return;
    event.preventDefault();
  });
  load();
  render();
})();
</script>
</body>
</html>
`;
}
