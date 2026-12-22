import { liveMarker } from './live-marker.js'
import { panelMessages } from './messages.js'

export const { t, language } = panelMessages(document.documentElement.lang || navigator.language)
document.documentElement.lang = language

export function element(tag, attributes, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === 'function') {
      node.addEventListener(key, value)
    } else if (value !== undefined && value !== false) {
      node.setAttribute(key, value === true ? '' : String(value))
    }
  }
  for (const child of children.flat()) {
    if (child !== undefined && child !== null && child !== false) {
      node.append(child instanceof Node ? child : String(child))
    }
  }
  return node
}
export const group = (type, ...children) => element('div', { class: type }, ...children)
export const button = (label, action, style = '') =>
  element('button', { type: 'button', click: action, class: style }, label)
export const primary = (label) =>
  element('button', { type: 'button', class: 'primary', 'data-commit': true }, label)
export const title = (text) => element('h1', {}, text)
export const heading = (text) => element('h2', {}, text)
export const note = (text) => element('p', { class: 'muted' }, text)
export const empty = (text) => element('p', { class: 'empty' }, text)
export const meta = (...items) =>
  group('meta', ...items.filter(Boolean).map((label) => element('span', {}, label)))
export const words = (value) => t(String(value).replaceAll('_', ' '))
export const time = (value) => new Date(value).toLocaleString(language)
export const code = (value) =>
  element('pre', {}, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
export const details = (text, ...content) =>
  element('details', {}, element('summary', {}, text), ...content)
export const split = (text) =>
  text
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
export function field(name, label, value = '', attrs = {}) {
  const { choices, lines, ...rest } = attrs
  const control = choices
    ? element(
        'select',
        { name, ...rest },
        choices.map((choice) => {
          const [key, text] = Array.isArray(choice) ? choice : [choice, words(choice)]
          return element('option', { value: key, selected: key === value }, text)
        })
      )
    : lines
      ? element('textarea', { name, rows: lines, ...rest }, value ?? '')
      : element('input', { name, value: value ?? '', ...rest })
  control.setAttribute('aria-label', label)
  return element('label', {}, label, control)
}
export function form(save, ...content) {
  // The panel shell cancels native submits at capture time to prevent navigation.
  const editor = element('form', {}, ...content)
  const commit = editor.querySelector('[data-commit]')
  commit?.addEventListener('click', () => {
    if (editor.reportValidity()) {
      // Flush a pending change before a successful save can clear the draft.
      if (editor.contains(document.activeElement)) {
        document.activeElement.blur()
      }
      save(Object.fromEntries(new FormData(editor)), editor)
    }
  })
  editor.addEventListener('keydown', (event) => {
    if (commit && event.key === 'Enter' && !event.isComposing && event.target.tagName === 'INPUT') {
      event.preventDefault()
      commit.click()
    }
  })
  return editor
}
export function pageControls(previous, cursor, refresh) {
  const controls = group('actions')
  if (previous.length) {
    controls.append(
      button(t('Newer'), () => {
        previous.pop()
        refresh()
      })
    )
  }
  if (cursor) {
    controls.append(
      button(t('Older'), () => {
        previous.push(cursor)
        refresh()
      })
    )
  }
  return controls
}

export const statuses = ['triage', 'backlog', 'todo', 'in_progress', 'done', 'canceled']
export const priorities = ['none', 'low', 'medium', 'high', 'urgent']
export const kinds = ['bug', 'task', 'test_gap', 'idea']
export const reasons = ['wont_do', 'duplicate', 'already_fixed', 'cannot_reproduce']
export function issueRow(item, open, description) {
  const row = button(
    [
      element('span', { class: 'mono muted' }, item.id),
      element(
        'strong',
        {},
        item.title,
        meta(
          item.kind && words(item.kind),
          item.priority && item.priority !== 'none' ? words(item.priority) : null,
          Array.isArray(item.labels) ? item.labels.map((l) => l.name).join(', ') : item.labels,
          liveMarker(item.live),
          description
        )
      ),
      element('span', { class: 'badge' }, words(item.status))
    ],
    () => open(item.id),
    'row'
  )
  if (item.uid) {
    row.dataset.issue = item.uid
    row.dataset.id = item.id
  }
  return row
}
