import { element, t } from './controls.js'

const NARROWEST = 30
const WIDEST = 70
const STEP = 5

export const sideBySide = () => window.matchMedia('(min-width: 60rem)').matches

/** The list with the open issue beside it, or in its place when the panel is narrow. */
export function createWorkbench(listPane, state) {
  const detail = element('section', { class: 'detail-pane', 'aria-label': t('Issue details') })
  const separator = element('div', {
    class: 'separator',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': t('Resize issue details'),
    'aria-valuemin': NARROWEST,
    'aria-valuemax': WIDEST
  })
  const node = element('div', { class: 'workbench' }, listPane, separator, detail)

  function resize(percent) {
    const width = Math.round(Math.min(WIDEST, Math.max(NARROWEST, percent)))
    state.paneWidth = width
    node.style.setProperty('--detail-width', `${width}%`)
    separator.setAttribute('aria-valuenow', String(width))
  }
  separator.addEventListener('keydown', (event) => {
    const next = {
      ArrowLeft: state.paneWidth + STEP,
      ArrowRight: state.paneWidth - STEP,
      Home: NARROWEST,
      End: WIDEST
    }[event.key]
    if (next !== undefined) {
      event.preventDefault()
      resize(next)
    }
  })
  separator.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) {
      return
    }
    event.preventDefault()
    separator.setPointerCapture(event.pointerId)
    separator.onpointermove = (pointer) => {
      const bounds = node.getBoundingClientRect()
      resize(((bounds.right - pointer.clientX) / bounds.width) * 100)
    }
    separator.onlostpointercapture = () => {
      separator.onpointermove = separator.onlostpointercapture = null
    }
  })

  return {
    node,
    detail,
    show(content) {
      resize(state.paneWidth)
      detail.replaceChildren(...(content ?? []))
      node.classList.toggle('has-detail', !!content)
    }
  }
}

/** Moves focus between issues with the arrow keys or j and k. */
export function moveThroughIssues(list, event) {
  const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[event.key]
  const from = event.target
  if (!step || !(list.contains(from) || from === document.body || from.tagName === 'MAIN')) {
    return
  }
  const issues = [...list.querySelectorAll('[data-issue]')]
  const at = issues.indexOf(from)
  const next = issues[at === -1 ? 0 : Math.min(issues.length - 1, Math.max(0, at + step))]
  if (next) {
    event.preventDefault()
    next.focus()
    next.scrollIntoView({ block: 'nearest' })
  }
}
