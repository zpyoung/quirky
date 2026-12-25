import { copyText } from '@quirky/plugin-sdk/copy-text'
import { refusalMessage } from './refusal-messages.js'
import { titleOf } from './resource-name.js'
import { createEarlierSources } from './earlier-sources.js'
import { createExactCopies } from './exact-copies.js'
import { openLinkedWork } from './linked-work.js'
import { createSourceChecks } from './source-checks.js'
import { resourceRow } from './resource-row.js'
import { openStarted } from './started-work.js'
import { isEdited, isForm, PEOPLE_ONLY, ROW_CHANGES } from './row-changes.js'

export const NEEDS_PURPOSE = 'Say why it matters in this collection.'
export const SHARED = 'Agents can use it now, when someone starts work with it.'
export const CHANGED_ELSEWHERE = 'This changed somewhere else. Check it and try again.'
const ORDER_CHANGED = 'The order changed somewhere else. Check it and move this again.'

/** What changes the exact copies that may be on screen. */
const ENDS_COPIES = new Set(['remove', 'withdraw'])

const RELINK_REFUSALS = {
  revision_conflict: CHANGED_ELSEWHERE,
  source_changed: 'This changed again after it was checked, so nothing was updated.'
}

/** Draws the rows and runs the one change that can be open in them. */
export function createRowEditing(panel, list) {
  const { t, language, state, say, change, read } = panel
  /**
   * `{id, kind, target, revision, values, after, used, replacement, changed, gone, stray, quiet,
   * operationId}`.
   * `quiet` hides the question, because a move only asks when it could not be made at once.
   */
  let open = null
  /** A form to open again once its row is loaded. */
  let kept = null

  const checks = createSourceChecks(panel, {
    render,
    ask: (row, replacement) => {
      const shown = rowOf(row.entry.id)
      if (shown) {
        begin(shown, 'relink', { replacement, used: `repair-${replacement.repair}` })
      }
    }
  })
  const earlier = createEarlierSources(panel, render)
  const copies = createExactCopies(panel, (row) =>
    row.entry.source.kind === 'project-path'
      ? checks.actions.checkoutOf(checks.actions.stateOf(row))
      : undefined
  )
  const rowOf = (id) => state.rows.find(({ entry }) => entry.id === id)
  const memberIndex = (id) => state.rows.findIndex(({ membership }) => membership?.id === id)
  const control = (id, name) =>
    [...list.children]
      .find((row) => row.dataset.resource === id)
      ?.querySelector(`[data-control="${name}"]`)

  function holdsDraft() {
    const row = open && rowOf(open.id)
    return Boolean(row && isForm(open.kind) && isEdited(open, row))
  }

  /** Redraws the rows without moving the keyboard focus or the text cursor. */
  function render() {
    const active = document.activeElement
    const id = active?.closest('[data-resource]')?.dataset.resource
    const name = active?.dataset.control
    const [start, end] = [active?.selectionStart, active?.selectionEnd]
    list.replaceChildren(
      ...state.rows.map((row) =>
        resourceRow(row, open?.id === row.entry.id && !open.quiet ? open : null, {
          t,
          language,
          canEdit: state.canEdit,
          // One row alone has no neighbors to move past.
          canReorder: state.canEdit && !state.only,
          collection: state.collection,
          titleOf: (membershipId) => {
            const named = state.rows[memberIndex(membershipId)]
            return named ? titleOf(named) : null
          },
          neighbors,
          begin,
          pin: (pinned) => void togglePin(pinned),
          share: (shared) => void toggleShared(shared),
          copy: (text) =>
            copyText(text) ? say('Copied.') : say("Couldn't copy. Try again.", true),
          move: (moved, after, used) => void move(moved, after, used),
          moveDown: (moved) => void moveDown(moved),
          drop: moveBeside,
          showCollection: (collectionId) => panel.goTo(state.key, collectionId),
          save: () => void commit(),
          cancel: close,
          linksOf: panel.linkedWork.partFor,
          linksOpen: panel.linkedWork.isOpenFor,
          toggleLinks: panel.linkedWork.toggle,
          showWork: (id) => void openLinkedWork(panel, state.key, id),
          openStart: (start) => void openStarted(panel, state.key, start),
          earlierOf: earlier.partFor,
          earlierOpen: earlier.isOpenFor,
          toggleEarlier: earlier.toggle,
          copiesOf: ({ id }) => copies.partFor(id),
          copiesOpen: ({ id }) => copies.isOpenFor(id),
          toggleCopies: ({ id }) => copies.toggle(id),
          saveCopy: copies.save,
          ...checks.actions
        })
      )
    )
    const next = id && name ? control(id, name) : null
    next?.focus()
    if (typeof start === 'number' && next?.setSelectionRange) {
      next.setSelectionRange(start, end)
    }
  }

  function begin(row, kind, extra = {}) {
    if (panel.isBusy()) {
      return
    }
    panel.leaveDrafts(() => {
      const { target, start } = ROW_CHANGES[kind]
      open = {
        id: row.entry.id,
        kind,
        target: target(row).id,
        revision: target(row).revision,
        values: start?.(row) ?? {},
        operationId: crypto.randomUUID(),
        ...extra
      }
      say('')
      render()
      if (!open.quiet) {
        focusOpen()
      }
    }, [editor])
  }

  const focusOpen = () => control(open.id, Object.keys(open.values)[0] ?? 'save')?.focus()

  function close() {
    if (panel.isBusy()) {
      return
    }
    const { id, kind, used, gone, stray } = open
    open = null
    render()
    control(id, used ?? kind)?.focus()
    if (gone || stray) {
      void read()
    }
  }

  /** Sends the open change. Anything but success keeps what the user typed or asked for. */
  async function commit() {
    const sent = open
    const row = rowOf(sent.id)
    const { command, input, done, target } = ROW_CHANGES[sent.kind]
    if (sent.values.purpose?.trim() === '') {
      say(NEEDS_PURPOSE, true)
      control(sent.id, 'purpose')?.focus()
      return
    }
    const result = await change(command, {
      operationId: sent.operationId,
      id: sent.target,
      expectedRevision: sent.revision,
      ...input(sent, row)
    })
    if (open !== sent) {
      return
    }
    if (sent.kind === 'relink' && result && result.code !== 'placements_changed') {
      checks.forget(sent.id)
    }
    // Another read can have replaced the row while this was sent.
    const shown = rowOf(sent.id) ?? row
    const wasQuiet = sent.quiet
    sent.quiet = false
    if (!result) {
      render()
      if (wasQuiet) {
        focusOpen()
      }
    } else if (result.ok) {
      open = null
      if (await read()) {
        focusAfter(sent)
        say(done)
        if (ENDS_COPIES.has(sent.kind)) {
          copies.refresh()
        }
      }
    } else if (result.code === 'revision_conflict' && sent.kind === 'move') {
      await askToMoveAgain(sent)
    } else if (sent.kind === 'relink' && result.code !== 'placements_changed') {
      // It may point somewhere else by now, so nothing is offered before it is checked again.
      open = null
      if (await read()) {
        say(RELINK_REFUSALS[result.code] ?? refusalMessage(result.code), true)
      }
    } else if (result.code === 'revision_conflict') {
      shown[target(shown) === shown.entry ? 'entry' : 'membership'] = result.current
      askAgain(sent, result.current.revision)
    } else if (result.code === 'placements_changed') {
      Object.assign(shown, { placements: result.placements, associations: result.associations })
      askAgain(sent, sent.revision)
    } else if (result.code === 'not_found' && isForm(sent.kind)) {
      markGone()
    } else if (isForm(sent.kind)) {
      sent.operationId = crypto.randomUUID()
      render()
      say(refusalMessage(result.code), true)
    } else {
      open = null
      if (await read()) {
        say(refusalMessage(result.code), result.code !== 'not_found')
      }
    }
  }

  /** The record is gone, so its text can only be copied. */
  function markGone() {
    open.gone = true
    say('')
    render()
  }

  /** Shows what the owning host has now and asks again. */
  function askAgain(sent, revision) {
    Object.assign(sent, { revision, changed: true, operationId: crypto.randomUUID() })
    say('')
    render()
    focusOpen()
  }

  async function askToMoveAgain(sent) {
    if (!(await read())) {
      return
    }
    const present = (id) => id === null || memberIndex(id) !== -1
    if (open === sent && present(sent.after)) {
      askAgain(sent, state.collection.revision)
      return
    }
    open = null
    render()
    say(ORDER_CHANGED, true)
  }

  function focusAfter({ id, kind, used }) {
    const target = [used ?? kind, 'up', 'down', 'copy', 'note']
      .map((name) => control(id, name))
      .find((node) => node && !node.disabled)
    if (target) {
      target.focus()
    } else {
      panel.focusSave()
    }
  }

  function neighbors({ membership }) {
    const index = memberIndex(membership.id)
    return {
      first: index === 0,
      last: index === state.rows.length - 1 && !state.cursor,
      beforePrevious: state.rows[index - 2]?.membership.id ?? null,
      next: state.rows[index + 1]?.membership.id ?? null
    }
  }

  async function move(row, after, used = null) {
    if (panel.isBusy()) {
      return
    }
    begin(row, 'move', { after, used, quiet: true, revision: state.collection.revision })
    if (open?.quiet && open.id === row.entry.id) {
      await commit()
    }
  }

  /** The row to pass can be on a page that isn't loaded yet. */
  async function moveDown(row) {
    if (panel.isBusy()) {
      return
    }
    const { revision } = state.collection
    if (!neighbors(row).next && !(await read({ append: true }))) {
      return
    }
    if (state.collection.revision === revision) {
      await move(row, neighbors(row).next, 'down')
    } else {
      say(ORDER_CHANGED, true)
    }
  }

  /** Drops a row before or after the one under the pointer. */
  function moveBeside(row, overId, before) {
    const others = state.rows.filter(({ entry }) => entry.id !== row.entry.id)
    const over = others.findIndex(({ entry }) => entry.id === overId)
    const after = others[before ? over - 1 : over]?.membership.id ?? null
    const index = memberIndex(row.membership.id)
    if (over !== -1 && after !== (state.rows[index - 1]?.membership.id ?? null)) {
      void move(row, after)
    }
  }

  async function togglePin({ entry }) {
    const pinned = entry.pinnedAt === null
    await changeAtOnce('resources.pin', entry, { pinned }, pinned ? 'Pinned.' : 'Unpinned.')
  }

  async function toggleShared(row) {
    const { entry } = row
    if (entry.visibility !== 'agents') {
      await changeAtOnce('resources.share', entry, { visibility: 'agents' }, SHARED)
      return
    }
    const usable = await copies.usableOf(entry.id)
    if (usable === 0) {
      await changeAtOnce('resources.share', entry, { visibility: 'people' }, PEOPLE_ONLY)
    } else if (usable !== null) {
      begin(row, 'withdraw', { copies: usable, used: 'share' })
    }
  }

  /** For a change that needs no question, because the user can undo it or loses nothing by it. */
  async function changeAtOnce(command, entry, input, done) {
    const result = await change(command, {
      operationId: crypto.randomUUID(),
      id: entry.id,
      expectedRevision: entry.revision,
      ...input
    })
    if (!result || !(await read())) {
      return
    }
    if (result.ok) {
      say(done)
    } else if (result.code === 'revision_conflict') {
      say(CHANGED_ELSEWHERE, true)
    } else {
      say(refusalMessage(result.code), true)
    }
  }

  const editor = {
    render,
    checks,
    copies,
    holdsDraft,
    markGone,
    focus: () => (control(open.id, 'save') ?? control(open.id, 'cancel'))?.focus(),
    reset() {
      open = null
      earlier.reset()
      copies.reset()
    },
    /** The rows to show after a read. A row with typed text stays, so the text can't vanish. */
    keepOpenRow(rows) {
      if (!open) {
        return rows
      }
      const index = state.rows.findIndex(({ entry }) => entry.id === open.id)
      if (rows.some(({ entry }) => entry.id === open.id)) {
        open.stray = false
        return rows
      }
      if (!holdsDraft()) {
        open = null
        return rows
      }
      open.stray = true
      return rows.toSpliced(index, 0, state.rows[index])
    },
    /** Opens a form from an earlier view again, once its row has been read. */
    resume() {
      const row = kept && rowOf(kept.id)
      if (row && !open && state.canEdit && ROW_CHANGES[kept.kind].target(row)) {
        open = { ...kept, target: ROW_CHANGES[kept.kind].target(row).id }
        open.operationId = crypto.randomUUID()
      }
      kept = null
    },
    capture() {
      if (!holdsDraft()) {
        return null
      }
      const { id, kind, revision, values } = open
      return { id, kind, revision, values }
    },
    restore(form) {
      if (form && Object.hasOwn(ROW_CHANGES, form.kind) && isForm(form.kind)) {
        const { id, kind, revision, values } = form
        kept = { id, kind, revision, values }
      }
    }
  }
  return editor
}
