import { copyText } from '@quirky/plugin-sdk/copy-text'
import { invoke } from '@quirky/plugin-sdk/panel'
import { openLinkedWork } from './linked-work.js'
import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'
import { kindOf } from './resource-row.js'
import { openStarted, startedUse } from './started-work.js'

const TYPING_PAUSE_MS = 200
export const LINK_GONE =
  "This link doesn't work here. The resource was removed or isn't shared with you."
const FIELD_NAMES = { name: 'Name', address: 'Address', text: 'Text', note: 'Shared note' }

/** Finds saved resources in every shared project, or in the part of them the user chooses. */
export function createResourceSearch(panel, main) {
  const { t, state, say } = panel
  const find = (selector) => main.querySelector(selector)
  const query = find('#query')
  const where = find('#search-in')
  const workstream = find('#search-workstream')
  const picks = find('#search-projects')
  const list = find('#results')
  const more = find('#more-results')
  const saved = main.querySelectorAll('.saved')
  const found = { items: [], total: 0, cursor: null }
  let turn = 0
  let follows = 0
  let typing

  /** Drops the answer that is still on its way. */
  function pause() {
    clearTimeout(typing)
    turn += 1
  }

  const text = () => query.value.trim()
  const chosen = () => [...picks.querySelectorAll('input:checked')].map(({ value }) => value)

  function placeToSearch() {
    switch (where.value) {
      case 'project':
        return { projectKeys: [state.key] }
      case 'collection':
        return {
          projectKeys: [state.key],
          association: { kind: 'collection', id: state.collectionId }
        }
      case 'workspace':
        return {
          projectKeys: [state.key],
          association: { kind: 'workspace', id: state.workspace.id }
        }
      case 'workstream':
        return {
          projectKeys: [state.key],
          association: { kind: 'workstream', id: workstream.value }
        }
      case 'chosen':
        return { projectKeys: chosen() }
      default:
        return {}
    }
  }

  function clearResults() {
    turn += 1
    Object.assign(found, { items: [], total: 0, cursor: null })
    render()
  }

  /** Only the last search can answer, so a slow reply never replaces a newer one. */
  async function run({ append = false } = {}) {
    clearTimeout(typing)
    if (!text()) {
      close()
      return
    }
    const place = placeToSearch()
    if (place.projectKeys?.length === 0) {
      clearResults()
      say('Choose at least one project to search.')
      return
    }
    const at = ++turn
    let reply
    try {
      reply = await invoke('resources.search', {
        query: text(),
        ...place,
        ...(append ? { cursor: found.cursor } : {})
      })
    } catch {
      reply = null
    }
    if (at !== turn) {
      return
    }
    if (append && reply?.code === 'invalid_cursor') {
      await run()
      return
    }
    if (!reply?.ok) {
      clearResults()
      say(reply ? refusalMessage(reply.code) : panel.unreachable, true)
      return
    }
    const { items, total, nextCursor } = reply.value
    Object.assign(found, {
      items: append ? [...found.items, ...items] : items,
      total,
      cursor: nextCursor
    })
    say('{shown} of {total} results', false, { shown: found.items.length, total })
    render()
  }

  function render() {
    const searching = text() !== ''
    saved.forEach((part) => {
      part.hidden = searching
    })
    list.hidden = !searching
    more.hidden = !searching || !found.cursor
    list.replaceChildren(...found.items.map(resultRow))
  }

  function resultRow(item) {
    const { title, project, source, projectKey, matches, uses, useCount, route } = item
    const reasons = matches
      .filter(({ field, excerpt }) => field !== 'name' || excerpt !== title)
      .map(({ field, excerpt, use }) =>
        element(
          'p',
          { class: 'detail' },
          element('span', {}, use ? t('In “{name}”', { name: use }) : t(FIELD_NAMES[field])),
          ' ',
          excerpt
        )
      )
    return element(
      'li',
      { 'data-resource': item.id },
      element(
        'div',
        { class: 'row' },
        element(
          'div',
          { class: 'about' },
          button(title, 'result', () => open(item, item.collectionId), { class: 'quiet result' }),
          element(
            'p',
            { class: 'meta' },
            [project, kindOf({ source, scope: { projectKey } }, t)].join(' · ')
          ),
          ...reasons,
          useCount === 0
            ? null
            : element(
                'p',
                { class: 'meta', 'data-uses': '' },
                ...usesOf(item),
                ...(useCount > uses.length
                  ? [
                      ' ',
                      button(
                        t('{count} more', { count: useCount - uses.length }),
                        'more-uses',
                        () => void showMoreUses(item),
                        { class: 'quiet' }
                      )
                    ]
                  : [])
              )
        ),
        element(
          'div',
          { class: 'actions' },
          button(t('Copy Quirky link'), 'route', () => copyLink(route), {
            class: 'quiet',
            'aria-label': t('Copy Quirky link to {name}', { name: title })
          })
        )
      )
    )
  }

  const startView = (item) => ({
    t,
    canEdit: state.canEdit,
    openStart: (start) => void openStarted(panel, item.projectKey, start)
  })

  /** Collections first, then the work it is linked to and the work that was started from it. */
  function usesOf(item) {
    const collections = item.uses.filter(({ kind }) => kind === 'collection')
    const work = item.uses.filter(({ associationId }) => associationId)
    const starts = item.uses.filter(
      ({ kind, associationId }) => kind !== 'collection' && !associationId
    )
    const named = (label, uses, place) =>
      uses.length > 0
        ? [element('span', {}, t(label)), ...uses.flatMap((use) => [' ', place(use)])]
        : []
    const view = startView(item)
    return [
      ...named('In', collections, ({ id, name }) =>
        button(name, `use-${id}`, () => open(item, id), { class: 'quiet' })
      ),
      collections.length > 0 && work.length > 0 ? ' ' : null,
      ...named('Linked to', work, ({ kind, id, name, associationId }) =>
        kind === 'workstream' && state.canEdit
          ? button(
              name,
              `use-${id}`,
              () => void openLinkedWork(panel, item.projectKey, associationId),
              { class: 'quiet' }
            )
          : element('strong', {}, name)
      ),
      starts.length > 0 && collections.length + work.length > 0 ? ' ' : null,
      ...named('Used in', starts, (start) => startedUse(start, view))
    ]
  }

  /** The first page starts over, because the search only returned a few. */
  async function showMoreUses(item) {
    const at = turn
    let reply
    try {
      reply = await invoke('resources.backlinks', {
        projectKey: item.projectKey,
        id: item.id,
        ...(item.usesCursor ? { cursor: item.usesCursor } : {})
      })
    } catch {
      reply = null
    }
    if (at !== turn) {
      return
    }
    if (!reply?.ok) {
      say(reply ? refusalMessage(reply.code) : panel.unreachable, true)
      return
    }
    const { items, total, nextCursor } = reply.value
    item.uses = item.usesCursor ? [...item.uses, ...items] : items
    Object.assign(item, { useCount: total, usesCursor: nextCursor })
    render()
    list.querySelector(`[data-resource="${item.id}"] [data-uses] button:last-of-type`)?.focus()
  }

  const copyLink = (route) =>
    copyText(route) ? say('Copied.') : say("Couldn't copy. Try again.", true)

  const open = ({ projectKey, id }, collectionId) =>
    panel.want({ key: projectKey, collectionId, only: id })

  function close() {
    clearTimeout(typing)
    query.value = ''
    clearResults()
  }

  function updatePlaces() {
    const before = where.value
    const workspace = state.workspace?.key === state.key && state.workspace.id
    const places = [
      ['', 'All shared projects'],
      ...(state.key ? [['project', 'This project or folder']] : []),
      ...(state.collectionId ? [['collection', 'This collection']] : []),
      ...(workspace ? [['workspace', 'This workspace']] : []),
      ...(state.key && state.workstreams.length > 0 ? [['workstream', 'One Workstream']] : []),
      ...(panel.scopes().length > 1 ? [['chosen', 'Projects you choose']] : [])
    ]
    where.replaceChildren(...places.map(([value, name]) => element('option', { value }, t(name))))
    where.value = places.some(([value]) => value === before) ? before : ''
    const picked = workstream.value
    workstream.replaceChildren(
      ...state.workstreams.map(({ id, name }) => element('option', { value: id }, name))
    )
    const isListed = state.workstreams.some(({ id }) => id === picked)
    workstream.value = isListed ? picked : (state.workstreams[0]?.id ?? '')
    const kept = new Set(chosen())
    picks.replaceChildren(
      ...panel.scopes().map(({ key, text: name }) => {
        const box = element('input', { type: 'checkbox', value: key, change: () => void run() })
        box.checked = kept.has(key)
        return element('label', { class: 'scope-choice' }, box, element('span', {}, name))
      })
    )
    showPicks()
  }

  function showPicks() {
    picks.hidden = where.value !== 'chosen'
    workstream.hidden = where.value !== 'workstream'
  }

  query.addEventListener('input', () => {
    pause()
    if (text()) {
      typing = setTimeout(() => void run(), TYPING_PAUSE_MS)
    } else {
      close()
      say('')
    }
  })
  query.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      void run()
    } else if (event.key === 'Escape' && text()) {
      event.preventDefault()
      close()
      say('')
    }
  })
  where.addEventListener('change', () => {
    showPicks()
    if (text()) {
      void run()
    }
  })
  workstream.addEventListener('change', () => void run())
  more.addEventListener('click', () => void run({ append: true }))

  return {
    updatePlaces,
    pause,
    close,
    clearResults,
    /** Asks again after the shared projects or the records may have changed. */
    refresh: () => (text() ? run() : undefined),
    capture: () => text(),
    restore(value) {
      if (typeof value === 'string' && value.trim()) {
        query.value = value
        void run()
      }
    },
    copyLink,
    /** The owning host decides now, whatever the link could open when it was copied. */
    async follow(route) {
      const at = ++follows
      let reply
      try {
        reply = await invoke('resources.search', { query: route })
      } catch {
        reply = null
      }
      if (at !== follows) {
        return
      }
      const [item] = reply?.ok ? reply.value.items : []
      if (item) {
        open(item, item.collectionId)
      } else {
        panel.announce(reply?.ok ? LINK_GONE : panel.unreachable)
      }
    }
  }
}
