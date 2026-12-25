import { invoke } from '@quirky/plugin-sdk/panel'
import { copyText } from './copy-text.js'
import { copyProblem, leftOut } from './exact-copy-description.js'
import { copyItem, copyQuestion } from './exact-copy-item.js'
import { isFile } from './file-description.js'
import { button, element } from './panel-element.js'
import { controlIn, focusIfActive, redraw } from './panel-focus.js'
import { refusalMessage } from './refusal-messages.js'

const LISTED = 20
const COPYING_NOTICE_DELAY_MS = 200
const SAVED = "Exact copy saved. Later changes to the source don't affect it."
const SAVED_FILE =
  "Exact copy saved. Later changes to the source don't affect it. Unsaved changes in an editor aren't included."
const PEOPLE_ONLY = 'Only people can use this. Choose Let agents use this first.'

/**
 * The exact copies of one resource, drawn inside its row, or of the whole project. Only the copies
 * of the project show those whose resource was removed.
 */
export function createExactCopies(panel, checkoutFor) {
  const { t, language, state, say, change, unreachable } = panel
  const node = element('div', { class: 'linked', role: 'group', 'aria-label': t('Exact copies') })
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' })
  /**
   * `{key, resourceId, items, cursor, shown, detailed, asking}`. `resourceId` is null for the whole
   * project, `items` until they are read. `shown` is the one text on screen.
   */
  let open = null
  /** A retry of the same save keeps its operation ID, so a lost reply can't save twice. */
  let submission = null

  const isOpenFor = (resourceId) => Boolean(open) && open.resourceId === resourceId
  const focus = (...names) =>
    focusIfActive(names.map((name) => controlIn(node, name)).find((found) => found))
  const draw = () => redraw(node, open ? contents() : [])

  function contents() {
    const { items, cursor, asking } = open
    return [
      asking?.kind === 'save' ? saveQuestion(asking) : null,
      items?.length > 0
        ? element(
            'p',
            { class: 'hint' },
            t('Each one is a copy, not a check that the content is right.')
          )
        : null,
      items?.length > 0
        ? element('ul', { 'aria-label': t('Exact copies') }, ...items.map(itemOf))
        : null,
      items?.length === 0 ? element('p', { class: 'hint' }, t('No exact copies yet.')) : null,
      cursor
        ? button(t('Load more'), 'copies-more', () => void load({ append: true }), {
            class: 'quiet'
          })
        : null,
      items && open.resourceId
        ? element(
            'div',
            { class: 'actions' },
            button(t('Close'), 'copies-close', close, { class: 'quiet' })
          )
        : null
    ].filter(Boolean)
  }

  function itemOf(copy) {
    const item = copyItem(copy, {
      t,
      language,
      shown: open.shown,
      detailed: open.detailed,
      show: (id) => void showText(id),
      hide: hideText,
      take: (id) => void takeText(id),
      detail: (id) => {
        open.detailed = open.detailed === id ? null : id
        draw()
      },
      askToDelete
    })
    if (open.asking?.kind === 'delete' && open.asking.id === copy.id) {
      item.append(deleteQuestion())
    }
    return item
  }

  function saveQuestion({ row, omitted, checkouts, workspaceId }) {
    if (checkouts) {
      const select = element(
        'select',
        {
          'data-control': 'copy-checkout',
          'aria-label': t('Checkout to copy from'),
          change: () => {
            open.asking.workspaceId = select.value
          }
        },
        ...checkouts.map(({ workspaceKey, name }) =>
          element('option', { value: workspaceKey }, name)
        )
      )
      select.value = workspaceId
      return copyQuestion(
        t('More than one checkout has this. Which one should be copied?'),
        { t, cancel },
        select,
        button(
          t('Save exact copy'),
          'copy-confirm',
          () => void save(row, { workspaceId: open.asking.workspaceId }),
          { class: 'primary' }
        )
      )
    }
    const { count, reasons } = leftOut(omitted, panel)
    const text =
      count === 1
        ? '1 file would be left out: {reasons}. Save the copy without it?'
        : '{count} files would be left out: {reasons}. Save the copy without them?'
    return copyQuestion(
      t(text, { count, reasons }),
      { t, cancel },
      button(
        t(count === 1 ? 'Save without it' : 'Save without them'),
        'copy-confirm',
        () => void save(row, { workspaceId, omitted: count }),
        { class: 'primary' }
      )
    )
  }

  const deleteQuestion = () =>
    copyQuestion(
      t(
        'Delete this exact copy? Loops and pipelines that require it will pause. Those that already used it keep its text in their history and agent sessions.'
      ),
      { t, cancel },
      button(t('Delete copy'), 'copy-confirm', () => void remove(), { class: 'danger' })
    )

  const focusRow = (resourceId, name) =>
    focusIfActive(
      document.querySelector(`[data-resource="${resourceId}"] [data-control="${name}"]`)
    )
  /** An answered question is gone, and the keyboard focus with it. */
  const isFocusLost = () => document.activeElement === document.body

  /** Opens the copies of a row, or of the project for null. Only one list is open at a time. */
  function show(resourceId) {
    open = {
      key: state.key,
      resourceId,
      items: null,
      cursor: null,
      shown: null,
      detailed: null,
      asking: null
    }
  }

  function toggle(resourceId) {
    if (panel.isBusy()) {
      return
    }
    const again = isOpenFor(resourceId)
    if (again) {
      open = null
    } else {
      show(resourceId)
    }
    say('')
    draw()
    panel.redraw()
    if (!again) {
      void load()
    }
  }

  function close() {
    const { resourceId } = open
    open = null
    draw()
    panel.redraw()
    focusRow(resourceId, 'exact-copies')
  }

  async function load({ append = false } = {}) {
    const at = open
    const reply = await invoke('inputs.list', {
      projectKey: at.key,
      ...(at.resourceId ? { resourceId: at.resourceId } : {}),
      limit: append ? LISTED : Math.min(Math.max(at.items?.length ?? 0, LISTED), 100),
      ...(append ? { cursor: at.cursor } : {})
    }).catch(() => null)
    if (open !== at) {
      return false
    }
    if (!reply?.ok) {
      // A lost grant looks like a lost connection, so nothing read earlier stays on screen.
      open = null
      draw()
      panel.redraw()
      say(reply ? refusalMessage(reply.code) : unreachable, true)
      return false
    }
    const { items, nextCursor } = reply.value
    const known = new Set(append ? at.items.map(({ id }) => id) : [])
    at.items = append ? [...at.items, ...items.filter(({ id }) => !id || !known.has(id))] : items
    at.cursor = nextCursor
    draw()
    return true
  }

  async function readText(id) {
    const at = open
    const reply = await invoke('inputs.read', { projectKey: at.key, id }).catch(() => null)
    if (open !== at) {
      return null
    }
    if (!reply?.ok) {
      say(reply ? refusalMessage(reply.code) : unreachable, true)
      return null
    }
    if (reply.value.text === null) {
      if (await load()) {
        say('The text of this copy is gone.', true)
      }
      return null
    }
    return reply.value.text
  }

  async function showText(id) {
    const at = open
    const text = await readText(id)
    if (text !== null && open === at) {
      at.shown = { id, text }
      draw()
    }
  }

  function hideText() {
    open.shown = null
    draw()
  }

  async function takeText(id) {
    const text = open.shown?.id === id ? open.shown.text : await readText(id)
    if (text === null) {
      return
    }
    if (copyText(text)) {
      say('Copied.')
    } else {
      say("Couldn't copy. Try again.", true)
    }
  }

  /** `agreed` is what the user answered: the checkout to copy from, and how many files to omit. */
  async function save(row, agreed = {}) {
    if (panel.isBusy()) {
      return
    }
    const { entry } = row
    const workspaceId = agreed.workspaceId ?? checkoutFor(row)
    const input = {
      id: entry.id,
      expectedBindingRevision: entry.binding.revision,
      ...(workspaceId ? { workspaceId } : {}),
      ...(agreed.omitted ? { accept: { omitted: agreed.omitted } } : {})
    }
    const request = JSON.stringify([state.key, input])
    if (submission?.request !== request) {
      submission = { request, operationId: crypto.randomUUID() }
    }
    say('')
    const copying = setTimeout(() => say('Copying…'), COPYING_NOTICE_DELAY_MS)
    const result = await change('inputs.freeze', {
      operationId: submission.operationId,
      ...input
    }).finally(() => clearTimeout(copying))
    if (!result) {
      return
    }
    submission = null
    if (result.ok) {
      await showSaved(entry, result.value)
      return
    }
    await showRefusal(row, result, workspaceId)
  }

  async function showSaved(entry, { status, copy }) {
    if (!isOpenFor(entry.id)) {
      show(entry.id)
      panel.redraw()
    }
    open.asking = null
    const at = open
    if (!(await load())) {
      return
    }
    // A repeated save answers with the copy as it is by now.
    const problem = copyProblem(copy)
    if (problem) {
      say(problem, true)
      return
    }
    await showText(copy.id)
    if (open !== at || at.shown?.id !== copy.id) {
      return
    }
    if (isFocusLost()) {
      focus(`copy-show-${copy.id}`)
    }
    if (status === 'exists') {
      say("You already have this exact copy. It's now kept until {date}.", false, {
        date: date.format(copy.expiresAt)
      })
    } else {
      say(isFile(entry) ? SAVED_FILE : SAVED)
    }
  }

  async function showRefusal(row, result, workspaceId) {
    const { code, omitted, checkouts } = result
    if (code === 'partial_source' || code === 'choose_checkout') {
      ask(row.entry.id, {
        kind: 'save',
        row,
        omitted,
        checkouts,
        workspaceId: checkouts ? checkouts[0].workspaceKey : workspaceId
      })
      return
    }
    if (open?.asking) {
      open.asking = null
      draw()
      if (isFocusLost()) {
        focusRow(row.entry.id, 'exact-copy')
      }
    }
    if (code === 'revision_conflict' || code === 'not_found') {
      if (await panel.read()) {
        say(
          code === 'not_found'
            ? refusalMessage(code)
            : 'This changed somewhere else. Check it and try again.',
          true
        )
      }
      return
    }
    say(code === 'people_only' ? PEOPLE_ONLY : refusalMessage(code), true)
  }

  function ask(resourceId, asking) {
    const wasOpen = isOpenFor(resourceId)
    if (!wasOpen) {
      show(resourceId)
    }
    open.asking = asking
    say('')
    draw()
    panel.redraw()
    focus('copy-checkout', 'copy-confirm')
    if (!wasOpen) {
      void load()
    }
  }

  function askToDelete(id) {
    if (panel.isBusy()) {
      return
    }
    open.asking = { kind: 'delete', id, operationId: crypto.randomUUID() }
    say('')
    draw()
    focus('copy-confirm')
  }

  function cancel() {
    if (panel.isBusy()) {
      return
    }
    const { kind, id } = open.asking
    const { resourceId } = open
    open.asking = null
    draw()
    if (kind === 'delete') {
      focus(`copy-delete-${id}`)
    } else {
      focusRow(resourceId, 'exact-copy')
    }
  }

  async function remove() {
    const at = open
    const { id, operationId } = at.asking
    const result = await change('inputs.delete', { operationId, id })
    if (!result || open !== at) {
      return
    }
    at.asking = null
    if (at.shown?.id === id) {
      at.shown = null
    }
    if (await load()) {
      focus(`copy-details-${id}`, 'copies-close')
      say(result.ok ? 'Exact copy deleted.' : refusalMessage(result.code), !result.ok)
    }
  }

  return {
    toggle,
    save: (row) => void save(row),
    isOpenFor,
    /** The open copies, when they are those of this resource, or of the project for null. */
    partFor: (resourceId) => (isOpenFor(resourceId) ? node : null),
    /** How many can still be used, or null when nobody answered. */
    async usableOf(resourceId) {
      const reply = await change('inputs.list', { resourceId, limit: 1 })
      if (reply && !reply.ok) {
        say(refusalMessage(reply.code), true)
      }
      return reply?.ok ? reply.value.usable : null
    },
    refresh() {
      if (open) {
        void load()
      }
    },
    reset() {
      open = null
      draw()
    }
  }
}
