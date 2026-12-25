import { issueBoard, layoutPicker } from './board.js'
import { openBatchStart } from './batch-start.js'
import { captureButton } from './capture-button.js'
import {
  button,
  details,
  element,
  empty,
  field,
  form,
  group,
  issueRow,
  kinds,
  pageControls,
  primary,
  priorities,
  split,
  statuses,
  t,
  words
} from './controls.js'

const all = (items, label) => [['', label], ...items]
const choice = (filter, key) => filter[key]?.[0] ?? ''

export async function loadList(call, state) {
  const [result, views] = await Promise.all([
    call('inbox', { ...state.filters, before: state.pages.at(-1) }),
    call('views')
  ])
  return { result, views }
}

/**
 * The issue list or board. It outlives opening an issue and redraws only what changed, so scroll,
 * focus and half-filled filters stay put.
 */
export function createListPane({ state, call, save, perform, go, render, open, message, context }) {
  const selected = new Map()
  let projectKey
  const selection = group('actions')
  const tools = element('div', { class: 'stack' })
  const rows = element('div', {})
  const paging = element('div', {})
  const node = element(
    'div',
    { class: 'list-pane', role: 'region', 'aria-label': t('Issue list') },
    tools,
    selection,
    rows,
    paging
  )
  let toolsKey
  let rowsKey

  function listPage(filter) {
    selected.clear()
    state.filters = filter
    state.pages = []
    return go('Issues')
  }

  function toolbar(views) {
    const filter = state.filters
    const filters = form(
      (values) => {
        const next = {}
        for (const key of ['status', 'kind', 'priority', 'filedBy']) {
          if (values[key]) {
            next[key] = [values[key]]
          }
        }
        if (values.label) {
          next.label = split(values.label)
        }
        if (values.text) {
          next.text = values.text
        }
        if (values.ready) {
          next.readyOnly = true
        }
        listPage(next)
      },
      group(
        'fields',
        field('text', t('Search'), filter.text, {
          type: 'search',
          placeholder: t('Title, ID or text')
        }),
        field('status', t('Status'), choice(filter, 'status'), {
          choices: all(statuses, t('Any status'))
        }),
        field('kind', t('Kind'), choice(filter, 'kind'), { choices: all(kinds, t('Any kind')) }),
        field('priority', t('Priority'), choice(filter, 'priority'), {
          choices: all(priorities, t('Any priority'))
        }),
        primary(t('Apply')),
        button(t('Clear'), () => listPage({}))
      ),
      details(
        t('More filters and saved views'),
        group(
          'fields',
          field('label', t('Labels'), filter.label?.join(', ')),
          field('filedBy', t('Filed by'), choice(filter, 'filedBy'), {
            choices: all(['agent', 'human'], t('Anyone'))
          }),
          field('ready', t('Ready only'), 'yes', { type: 'checkbox', checked: filter.readyOnly })
        ),
        group(
          'actions',
          views.map((view) =>
            group(
              'actions',
              button(view.name, () => listPage(view.filter)),
              button(t('Remove {name}', { name: view.name }), () =>
                save('view.delete', { id: view.id })
              ),
              captureButton(context(), { type: 'view', id: view.id, title: view.name })
            )
          )
        )
      )
    )
    const saveFilter = form(
      ({ name }) => save('view.save', { name, filter }),
      group(
        'fields',
        field('name', t('Save current filters as'), '', { required: true, maxlength: 80 }),
        primary(t('Save view'))
      )
    )
    const claim = button(t('Claim next ready issue'), () =>
      perform(async () => {
        const { issue } = await call('claim')
        if (issue) {
          await render('Detail', issue.id)
        } else {
          message(t('No ready issues to claim.'))
        }
      })
    )
    const layout = layoutPicker(state.board, (board) => {
      state.board = board
      go('Issues')
    })
    return [filters, group('bar', layout, details(t('Save this view'), saveFilter), claim)]
  }

  function updateSelection() {
    selection.hidden = !selected.size
    if (selection.firstChild) {
      selection.firstChild.textContent = t('{count} selected', { count: selected.size })
      return
    }
    selection.replaceChildren(
      element('span', {}, t('{count} selected', { count: selected.size })),
      button(
        t('Start selected…'),
        () => openBatchStart(context(), [...selected.values()]),
        'primary'
      ),
      button(t('Clear selection'), () => {
        selected.clear()
        for (const checkbox of rows.querySelectorAll('[data-selection]')) {
          checkbox.checked = false
        }
        updateSelection()
      })
    )
  }

  function checkbox(issue) {
    if (!context().owner) {
      return null
    }
    if (!['todo', 'backlog', 'triage'].includes(issue.status)) {
      return element('span', { class: 'issue-selection', 'aria-hidden': 'true' })
    }
    const input = element('input', {
      type: 'checkbox',
      'aria-label': t('Select {id}', { id: issue.id }),
      'data-selection': issue.uid,
      checked: selected.has(issue.uid),
      change: () => {
        if (input.checked) {
          selected.set(issue.uid, issue)
        } else {
          selected.delete(issue.uid)
        }
        updateSelection()
      }
    })
    return element('label', { class: 'issue-selection' }, input)
  }

  const move = (issue, status, cancelReason) =>
    perform(async () => {
      await call('update', { id: issue.id, ifRevision: issue.revision, status, cancelReason })
      await render('Issues', '')
      message(t('Moved {id} to {status}.', { id: issue.id, status: words(status) }))
      const moved = rows.querySelector(`[data-issue="${CSS.escape(issue.uid)}"]`)
      const target = moved ?? node.querySelector('[aria-pressed="true"]')
      target?.focus()
    })

  // A card being dragged, moved or given a reason must not be replaced under the user.
  const busy = () =>
    !!rows.querySelector('.moving, form:not([hidden])') ||
    (rows.contains(document.activeElement) && document.activeElement.matches('select, input'))

  return {
    node,
    reset() {
      toolsKey = rowsKey = undefined
      if (projectKey !== state.key) {
        selected.clear()
        projectKey = state.key
      }
    },
    mark(id) {
      for (const row of rows.querySelectorAll('[data-id]')) {
        if (row.dataset.id === id) {
          row.setAttribute('aria-current', 'true')
        } else {
          row.removeAttribute('aria-current')
        }
      }
    },
    row(id) {
      return rows.querySelector(`[data-id="${CSS.escape(id)}"]`)
    },
    /** `background` marks a timed refresh, which yields to whatever the user is doing. */
    update({ result, views }, background = false) {
      if (projectKey !== state.key) {
        selected.clear()
        projectKey = state.key
      }
      const nextTools = JSON.stringify([state.filters, views, state.board])
      if (nextTools !== toolsKey && !(background && tools.contains(document.activeElement))) {
        toolsKey = nextTools
        tools.replaceChildren(...toolbar(views))
      }
      const nextRows = JSON.stringify([result, state.board, state.pages])
      // A foreground render always redraws, so a board card never keeps a stale choice.
      if (background && (nextRows === rowsKey || busy())) {
        return
      }
      rowsKey = nextRows
      const focused = rows.contains(document.activeElement)
        ? document.activeElement.closest('[data-issue]')?.dataset.issue
        : undefined
      const focusedSelection = document.activeElement?.dataset.selection
      for (const uid of selected.keys()) {
        const item = result.items.find((item) => item.uid === uid)
        if (item && ['todo', 'backlog', 'triage'].includes(item.status)) {
          selected.set(uid, item)
        } else {
          selected.delete(uid)
        }
      }
      updateSelection()
      const scrolled = node.scrollTop
      rows.replaceChildren(
        state.board
          ? issueBoard(result.items, open, move, checkbox)
          : result.items.length
            ? group(
                'list',
                result.items.map((item) =>
                  group('selectable-issue', checkbox(item), issueRow(item, open))
                )
              )
            : empty(t('No issues here. Change filters or file a new issue.'))
      )
      paging.replaceChildren(pageControls(state.pages, result.before, () => go('Issues')))
      node.scrollTop = scrolled
      if (focusedSelection) {
        rows
          .querySelector(`[data-selection="${CSS.escape(focusedSelection)}"]`)
          ?.focus({ preventScroll: true })
      } else if (focused) {
        rows.querySelector(`[data-issue="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
      }
    }
  }
}
