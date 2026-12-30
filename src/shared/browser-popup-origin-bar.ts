export const POPUP_ORIGIN_BAR_HEIGHT = 34

// Colors mirror the canonical tokens in src/renderer/src/assets/main.css
// (--background/--foreground/--border/--destructive); a data: URL page cannot
// import that stylesheet, so the values are inlined per theme here.
const ORIGIN_BAR_HEAD = `<!doctype html><html><head><meta charset="utf-8"><style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; height: 100vh; box-sizing: border-box; padding: 0 10px;
    display: flex; align-items: center; gap: 8px;
    overflow: hidden; white-space: nowrap;
    -webkit-user-select: none; user-select: none; cursor: default;
    font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    background: #fff; color: #0a0a0a; border-bottom: 1px solid #e5e5e5;
  }
  #insecure { display: none; color: #e40014; font-weight: 600; }
  body.insecure #insecure { display: inline; }
  /* Elide the START of long origins so the registrable domain stays visible
     (Chrome elides the same side): rtl container puts clip+ellipsis on the
     left; the bdi keeps the ASCII origin itself rendering LTR. */
  #origin-clip { overflow: hidden; text-overflow: ellipsis; direction: rtl; }
  #origin { unicode-bidi: isolate; direction: ltr; }
  @media (prefers-color-scheme: dark) {
    body { background: #0a0a0a; color: #fafafa; border-bottom-color: rgb(255 255 255 / 0.07); }
    #insecure { color: #ff6568; }
  }
</style></head>`

export function createPopupOriginBarDocument(origin?: {
  label: string
  insecure: boolean
}): string {
  // The optional label is inserted as escaped text, never as markup.
  const label = origin?.label.replaceAll('&', '&amp;').replaceAll('<', '&lt;') ?? ''
  const insecureClass = origin?.insecure ? ' class="insecure"' : ''
  return `${ORIGIN_BAR_HEAD}<body${insecureClass}><span id="insecure">Not secure</span><span id="origin-clip"><bdi id="origin">${label}</bdi></span></body></html>`
}
