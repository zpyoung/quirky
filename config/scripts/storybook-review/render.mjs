import { createHash } from 'node:crypto'

const statusLabels = new Map([
  ['new', 'New'],
  ['modified', 'Modified'],
  ['related', 'Related'],
  ['removed', 'Removed']
])

const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const html = (text) => text.replace(/[&<>"']/g, (character) => entities[character])
const jpeg = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/

function shot(label, images, missing) {
  const image =
    images && jpeg.test(images.dark) && jpeg.test(images.light)
      ? `<img alt="${label}" loading="lazy" decoding="async" data-dark="${images.dark}" data-light="${images.light}">`
      : `<p class="missing">${missing}</p>`
  return `<figure><figcaption>${label}</figcaption>${image}</figure>`
}

function storyCard(story, index, hidden, embedded) {
  const { id, title, name, status, before, after } = story
  const storyLink =
    embedded || status === 'removed'
      ? `<code>${html(id)}</code>`
      : `<a class="story-link" href="./index.html?path=/story/${encodeURIComponent(id.toWellFormed())}&amp;globals=theme:dark">Open in Storybook<span class="sr-only">: ${html(title)} / ${html(name)}</span></a>`
  return `<article id="review-story-${index}" data-story-id="${html(id)}"${hidden ? ' hidden' : ''} aria-labelledby="story-heading-${index}">
    <header class="story-header">
      <div><p class="story-title">${html(title)}</p><h2 id="story-heading-${index}" tabindex="-1">${html(name)}</h2></div>
      <div class="story-meta"><span class="badge">${statusLabels.get(status)}</span>${storyLink}</div>
    </header>
    <div class="comparison">
      ${shot('Before', before, status === 'new' ? 'New story' : 'No baseline')}
      ${shot('After', after, status === 'removed' ? 'Removed' : 'No capture')}
    </div>
  </article>`
}

const behavior = `
const root = document.documentElement;
const stories = document.getElementById('stories');
const cards = Array.from(stories.children);
const jump = document.getElementById('jump');
const jumpForm = document.getElementById('jump-form');
const count = document.getElementById('count');
const empty = document.getElementById('empty');
const scopes = document.querySelectorAll('[data-scope]');
const themes = document.querySelectorAll('button[data-theme]');
let all = root.dataset.view === 'all';
let theme = 'dark';

function updateImages(card) {
  for (const image of card.querySelectorAll('img')) {
    const source = image.dataset[theme];
    if (image.getAttribute('src') !== source) image.src = source;
  }
}

function showScope(next) {
  all = next;
  root.dataset.view = all ? 'all' : 'changed';
  for (const button of scopes) button.setAttribute('aria-pressed', String(button.dataset.scope === root.dataset.view));
  let visible = 0;
  for (const [index, card] of cards.entries()) {
    const hidden = !all && jump.options[index + 1].dataset.related === 'true';
    card.hidden = hidden;
    jump.options[index + 1].hidden = hidden;
    jump.options[index + 1].disabled = hidden;
    if (!hidden) {
      visible++;
      updateImages(card);
    }
  }
  if (jump.selectedOptions[0]?.disabled) jump.selectedIndex = 0;
  count.textContent = visible + ' of ' + cards.length + ' affected ' + (cards.length === 1 ? 'story' : 'stories');
  empty.hidden = visible !== 0;
  jumpForm.hidden = visible === 0;
}

for (const button of scopes) button.addEventListener('click', () => showScope(button.dataset.scope === 'all'));
for (const button of themes) button.addEventListener('click', () => {
  theme = button.dataset.theme;
  root.dataset.theme = theme;
  for (const toggle of themes) toggle.setAttribute('aria-pressed', String(toggle === button));
  for (const card of cards) {
    const link = card.querySelector('.story-link');
    if (link) link.setAttribute('href', link.getAttribute('href').replace(/theme:(dark|light)$/, 'theme:' + theme));
    if (!card.hidden) updateImages(card);
  }
});
jumpForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const target = document.getElementById(jump.value);
  if (!target || target.hidden) return;
  target.scrollIntoView({ block: 'start' });
  target.querySelector('h2').focus({ preventScroll: true });
});
for (const card of cards) if (!card.hidden) updateImages(card);
`

const scriptHash = createHash('sha256').update(behavior).digest('base64')

// Standalone snapshots of the canonical graphite tokens in src/renderer/src/assets/main.css.
const styles = `
:root {
  color-scheme: dark;
  --sidebar: #0c0d0f;
  --background: #16171b;
  --foreground: #eceef2;
  --muted: #22242b;
  --muted-foreground: #8a909b;
  --border: #24262c;
  --primary: #5fd0d6;
  --radius: .625rem;
  --mono: ui-monospace, SFMono-Regular, Consolas, monospace;
  font: 100%/1.5 system-ui, sans-serif;
}
:root[data-theme="light"] {
  color-scheme: light;
  --sidebar: #eef0f3;
  --background: #ffffff;
  --foreground: #1b1d22;
  --muted: #e7e9ef;
  --muted-foreground: #5f6671;
  --border: #e3e5ea;
  --primary: #14808a;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--sidebar); color: var(--foreground); letter-spacing: .01em; }
main { max-inline-size: 96rem; margin-inline: auto; padding: clamp(1rem, 4vw, 3rem); }
p, h1, h2, figure { margin: 0; }
a { color: var(--foreground); text-decoration-color: var(--primary); text-underline-offset: .2em; }
a:hover { text-decoration-thickness: .14em; }
:focus-visible { outline: 2px solid var(--primary); outline-offset: 3px; }
h1 { font-size: clamp(1.8rem, 4vw, 2.75rem); line-height: 1.1; letter-spacing: -.035em; }
h2 { font-size: 1.2rem; line-height: 1.3; }
code, .badge, figcaption { font-family: var(--mono); }
.page-header, .toolbar, .story-header, .story-meta {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: .75rem 1.25rem;
}
.page-header { align-items: end; padding-block-end: 1.5rem; }
.revisions { color: var(--muted-foreground); font-size: .85rem; margin-block-start: .65rem; }
.revisions code { color: var(--foreground); }
.toolbar { border-block: 1px solid var(--border); padding-block: .75rem; }
.controls, .toggle, .jump { display: flex; align-items: center; flex-wrap: wrap; gap: .35rem; }
.controls { gap: .65rem; }
.toggle { border: 1px solid var(--border); border-radius: var(--radius); background: var(--background); padding: .2rem; }
button, select {
  min-block-size: 2.25rem; font: inherit; font-size: .875rem; color: inherit;
  border: 1px solid var(--border); border-radius: calc(var(--radius) * .8); background: var(--background);
  padding: .35rem .65rem;
}
button { cursor: pointer; }
.toggle button { border-color: transparent; }
button:hover, button[aria-pressed="true"] { background: var(--muted); }
button[aria-pressed="true"] { border-color: var(--primary); font-weight: 600; }
select { min-inline-size: 0; max-inline-size: min(28rem, 100%); }
#count { padding-block: .85rem; color: var(--muted-foreground); font-size: .875rem; }
#stories { display: grid; gap: 1rem; }
article, .empty {
  background: var(--background); border: 1px solid var(--border); border-radius: var(--radius);
}
article { overflow-wrap: anywhere; scroll-margin-block-start: 1rem; }
.story-header { padding: 1rem; }
.story-title { color: var(--muted-foreground); font-size: .875rem; margin-block-end: .25rem; }
.story-meta { justify-content: flex-start; font-size: .8125rem; gap: .5rem .75rem; }
.story-meta code { color: var(--muted-foreground); }
.badge { background: var(--muted); border-radius: 100vw; padding: .15rem .55rem; }
.comparison { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border-block-start: 1px solid var(--border); }
figure + figure { border-inline-start: 1px solid var(--border); }
figcaption {
  padding: .45rem 1rem; border-block-end: 1px solid var(--border); color: var(--muted-foreground);
  font-size: .75rem; font-weight: 600; text-transform: uppercase; letter-spacing: .06em;
}
img, .missing { display: block; inline-size: 100%; background: var(--sidebar); }
img {
  block-size: auto; aspect-ratio: auto 16/10; object-fit: contain; object-position: center top;
  border-radius: 0 0 var(--radius) var(--radius);
}
.missing { display: grid; align-content: center; min-block-size: 3rem; padding: 1rem; color: var(--muted-foreground); }
.empty, noscript p { padding: 1rem; }
.sr-only { position: absolute; inline-size: 1px; block-size: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 40rem) {
  .comparison { grid-template-columns: minmax(0, 1fr); }
  figure + figure { border-inline-start: 0; border-block-start: 1px solid var(--border); }
}
`

export function renderReview(review, { all = false, embedded = false } = {}) {
  const { base, head, stories } = review
  const options = []
  const cards = []
  let visible = 0
  for (const [index, story] of stories.entries()) {
    const related = story.status === 'related'
    const hidden = !all && related
    if (!hidden) {
      visible++
    }
    options.push(
      `<option value="review-story-${index}" data-related="${related}"${hidden ? ' hidden disabled' : ''}>${html(story.title)} / ${html(story.name)}</option>`
    )
    cards.push(storyCard(story, index, hidden, embedded))
  }
  const shortSha = (sha) => `<code title="${html(sha)}">${html(sha.slice(0, 8))}</code>`
  const none =
    stories.length === 0
      ? 'No affected stories.'
      : 'No changed stories. Select All affected to see related stories.'
  return `<!doctype html>
<html lang="en" data-theme="dark" data-view="${all ? 'all' : 'changed'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Storybook review</title>
  <style>${styles}</style>
</head>
<body>
<main>
  <header class="page-header">
    <div><h1>Storybook review</h1><p class="revisions">Base ${shortSha(base)} · Head ${shortSha(head)}</p></div>
    ${embedded ? '' : '<a href="./index.html">Full Storybook</a>'}
  </header>
  <div class="toolbar">
    <div class="controls">
      <div class="toggle" role="group" aria-label="Story filter">
        <button type="button" data-scope="changed" aria-pressed="${!all}">Changed</button>
        <button type="button" data-scope="all" aria-pressed="${all}">All affected</button>
      </div>
      <div class="toggle" role="group" aria-label="Screenshot theme">
        <button type="button" data-theme="dark" aria-pressed="true">Dark</button>
        <button type="button" data-theme="light" aria-pressed="false">Light</button>
      </div>
    </div>
    <nav aria-label="Story navigation">
      <form class="jump" id="jump-form"${visible ? '' : ' hidden'}>
        <label for="jump">Jump to story</label>
        <select id="jump" required><option value="">Choose a story</option>${options.join('')}</select>
        <button type="submit">Go</button>
      </form>
    </nav>
  </div>
  <p id="count" role="status">${visible} of ${stories.length} affected ${stories.length === 1 ? 'story' : 'stories'}</p>
  <p id="empty" class="empty"${visible ? ' hidden' : ''}>${none}</p>
  <noscript><p>Enable JavaScript to view screenshots and change the review filters.</p></noscript>
  <div id="stories">${cards.join('\n')}</div>
</main>
<script>${behavior}</script>
</body>
</html>`
}
