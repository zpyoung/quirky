import { invoke } from '@quirky/plugin-sdk/panel'
import { ORIGIN_PROBLEMS } from './capture-description.js'
import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'
import { rowForm } from './row-prompts.js'

const KINDS = {
  project: 'Whole project',
  folder: 'Whole folder',
  worktree: 'Worktree',
  workstream: 'Workstream'
}
const STATES = {
  stopped: 'Stopped',
  closing: 'Closing',
  archived: 'Archived',
  missing: 'No longer there',
  unavailable: "Couldn't check this now"
}
const NEEDS_TARGET = 'Choose what to link to.'
const NEEDS_REASON = 'Say why it matters for this work.'
const LINK_CHANGED = 'This link changed somewhere else. Check it and try again.'
const LINK_REMOVED = 'This link was already removed.'

const sameSubject = (a, b) => a?.kind === b?.kind && a?.id === b?.id

/** Shows a linked Workstream in its own panel, which only the owning host can do. */
export async function openLinkedWork({ say, unreachable }, projectKey, id) {
  const reply = await invoke('associations.open', { projectKey, id }).catch(() => null)
  if (!reply?.ok) {
    say(reply ? refusalMessage(reply.code) : unreachable, true)
  } else if (reply.value.opened) {
    say('')
  } else {
    say(ORIGIN_PROBLEMS[reply.value.state], true)
  }
}

/** What one resource or collection is linked to. It is drawn inside the row it belongs to. */
export function createLinkedWork(panel) {
  const { t, state, say, change, read, unreachable } = panel
  const node = element('div', { class: 'linked', role: 'group', 'aria-label': t('Linked work') })
  /** `{key, subject, items, cursor, targets, form, removing}`. `items` is null until it is read. */
  let open = null

  const control = (name) =>
    [...node.querySelectorAll('[data-control]')].find((part) => part.dataset.control === name)
  const focus = (...names) =>
    names
      .map(control)
      .find((part) => part && !part.disabled)
      ?.focus()
  const isOpenFor = (subject) => Boolean(open && sameSubject(open.subject, subject))
  const holdsDraft = () => {
    const form = node.isConnected ? open?.form : null
    return Boolean(
      form &&
      (form.target || ['purpose', 'note'].some((key) => form.values[key] !== form.from[key]))
    )
  }

  function draw() {
    const active = document.activeElement
    const held = node.contains(active) ? active.dataset.control : null
    const [start, end] = [active?.selectionStart, active?.selectionEnd]
    node.replaceChildren(...(open?.items ? contents() : []))
    if (!held) {
      return
    }
    const next = control(held)
    next?.focus()
    if (typeof start === 'number' && next?.setSelectionRange) {
      next.setSelectionRange(start, end)
    }
  }

  function contents() {
    const { items, cursor, form } = open
    const adding = form && !form.id
    return [
      items.length > 0
        ? element('ul', { 'aria-label': t('Linked work') }, ...items.map(linkRow))
        : element('p', { class: 'hint' }, t('Not linked to any work yet.')),
      cursor
        ? button(t('Load more'), 'link-more', () => void load({ append: true }), { class: 'quiet' })
        : null,
      adding ? addForm(form) : null,
      element(
        'div',
        { class: 'actions' },
        state.canEdit && !adding ? button(t('Link to work'), 'link-add', () => begin(null)) : null,
        adding ? null : button(t('Close'), 'link-close', close, { class: 'quiet' })
      )
    ].filter(Boolean)
  }

  function linkRow({ association, state: found }) {
    const { id, target, purpose, note } = association
    const { name, kind } = target
    const opens =
      state.canEdit && kind === 'workstream' && !['missing', 'unavailable'].includes(found)
    const { form, removing } = open
    const facts = [t(KINDS[kind]), STATES[found] ? t(STATES[found]) : null].filter(Boolean)
    const item = element(
      'li',
      { 'data-link': id, 'data-state': found },
      element(
        'div',
        { class: 'row' },
        element(
          'div',
          { class: 'about' },
          opens
            ? button(name, `link-open-${id}`, () => void openLinkedWork(panel, open.key, id), {
                class: 'quiet result'
              })
            : element('strong', {}, name),
          element('p', { class: 'purpose' }, purpose),
          element('p', { class: 'meta' }, facts.join(' · ')),
          note ? element('p', { class: 'detail' }, note) : null
        ),
        state.canEdit && form?.id !== id && removing?.id !== id
          ? element(
              'div',
              { class: 'actions' },
              button(t('Edit'), `link-edit-${id}`, () => begin(association), {
                class: 'quiet',
                'aria-label': t('Edit the link to {name}', { name })
              }),
              button(t('Remove link'), `link-remove-${id}`, () => askToRemove(association), {
                class: 'quiet',
                'aria-label': t('Remove the link to {name}', { name })
              })
            )
          : null
      )
    )
    if (form?.id === id) {
      item.append(textForm(form))
    }
    if (removing?.id === id) {
      item.append(removalQuestion(name))
    }
    return item
  }

  const textForm = (form) =>
    rowForm(form, null, { t, save: () => void save(), cancel: () => cancelForm() })

  function removalQuestion(name) {
    const question = t('Remove the link to “{name}”? Nothing else changes.', { name })
    return element(
      'div',
      { class: 'actions', role: 'group', 'aria-label': question },
      element('p', { class: 'question' }, question),
      button(t('Remove link'), 'link-confirm', () => void remove(), { class: 'danger' }),
      button(t('Cancel'), 'link-keep', keep, { class: 'quiet' })
    )
  }

  function addForm(form) {
    const { targets } = open
    const option = ({ kind, id, name }) =>
      element('option', { value: JSON.stringify([kind, id]) }, name)
    const group = (name, options) =>
      options.length > 0 ? element('optgroup', { label: t(name) }, ...options.map(option)) : null
    const select = element(
      'select',
      {
        'data-control': 'link-target',
        change: () => {
          form.target = select.value
          form.operationId = crypto.randomUUID()
        }
      },
      element('option', { value: '' }, t(targets ? 'Choose…' : 'Loading…')),
      group(
        'Workstreams',
        (targets?.workstreams ?? []).map((one) => ({ kind: 'workstream', ...one }))
      ),
      group(
        'This project or folder',
        (targets?.places ?? []).filter(({ kind }) => kind !== 'worktree')
      ),
      group(
        'Worktrees',
        (targets?.places ?? []).filter(({ kind }) => kind === 'worktree')
      )
    )
    select.value = form.target
    return element(
      'div',
      { class: 'form' },
      element('label', { class: 'field' }, element('span', {}, t('Link to')), select),
      targets && !targets.workstreams
        ? element(
            'p',
            { class: 'hint' },
            t(
              'To link to a Workstream, turn on the Workstreams plugin and share this project with it.'
            )
          )
        : null,
      textForm(form)
    )
  }

  /** Opens the links of a row or of the shown collection, or closes them again. */
  function toggle(subject) {
    if (panel.isBusy()) {
      return
    }
    panel.leaveDrafts(() => {
      const again = isOpenFor(subject)
      open = again
        ? null
        : { key: state.key, subject, items: null, cursor: null, targets: null, form: null }
      say('')
      draw()
      panel.redraw()
      if (!again) {
        void load().then(() => focus('link-add', 'link-close'))
      }
    }, [editor])
  }

  function close() {
    const { subject } = open
    open = null
    draw()
    panel.redraw()
    const opener =
      subject.kind === 'collection'
        ? document.querySelector('#collection-work')
        : document.querySelector(`[data-resource="${subject.id}"] [data-control="linked"]`)
    opener?.focus()
  }

  async function load({ append = false } = {}) {
    const at = open
    const reply = await invoke('associations.list', {
      projectKey: at.key,
      subject: at.subject,
      ...(append ? { cursor: at.cursor } : {})
    }).catch(() => null)
    if (open !== at) {
      return false
    }
    if (!reply?.ok) {
      // A lost grant looks like a lost connection, so nothing read earlier stays on screen.
      if (!holdsDraft()) {
        open = null
        draw()
        panel.redraw()
      }
      say(reply ? refusalMessage(reply.code) : unreachable, true)
      return false
    }
    const { items, nextCursor } = reply.value
    const edited = at.form?.id && at.items?.find(({ association }) => association.id === at.form.id)
    const found = append ? [...at.items, ...items] : items
    const kept = edited && !found.some(({ association }) => association.id === at.form.id)
    Object.assign(at, { items: kept ? [edited, ...found] : found, cursor: nextCursor })
    draw()
    return true
  }

  /** Edits one link, or starts a new one when `association` is null. */
  function begin(association) {
    if (panel.isBusy()) {
      return
    }
    panel.leaveDrafts(() => {
      const from = { purpose: association?.purpose ?? '', note: association?.note ?? '' }
      open.form = {
        kind: 'link',
        scope: 'link-',
        id: association?.id ?? null,
        revision: association?.revision,
        target: '',
        from,
        values: { ...from },
        operationId: crypto.randomUUID()
      }
      open.removing = null
      say('')
      draw()
      focus(association ? 'link-purpose' : 'link-target')
      if (!association) {
        void loadTargets()
      }
    })
  }

  async function loadTargets() {
    const at = open
    const reply = await invoke('associations.targets', { projectKey: at.key }).catch(() => null)
    if (open !== at || !at.form || at.form.id) {
      return
    }
    if (reply?.ok) {
      at.targets = reply.value
      draw()
    } else {
      say(reply ? refusalMessage(reply.code) : unreachable, true)
    }
  }

  function cancelForm() {
    if (panel.isBusy()) {
      return
    }
    const { id, gone } = open.form
    open.form = null
    draw()
    focus(`link-edit-${id}`, 'link-add')
    if (gone) {
      void load()
    }
  }

  async function save() {
    const at = open
    const { form } = at
    const purpose = form.values.purpose.trim()
    const missing = [
      [!form.id && !form.target, 'link-target', NEEDS_TARGET],
      [!purpose, 'link-purpose', NEEDS_REASON]
    ].find(([fails]) => fails)
    if (missing) {
      say(missing[2], true)
      focus(missing[1])
      return
    }
    const text = { purpose, note: form.values.note.trim() || null }
    const [kind, id] = form.id ? [] : JSON.parse(form.target)
    const result = await (form.id
      ? change('associations.update', {
          operationId: form.operationId,
          id: form.id,
          expectedRevision: form.revision,
          ...text
        })
      : change('associations.link', {
          operationId: form.operationId,
          subject: at.subject,
          target: { kind, id },
          ...text
        }))
    if (!result || open !== at || at.form !== form) {
      return
    }
    if (result.ok) {
      at.form = null
      await showChange(at, [`link-edit-${result.value.association.id}`, 'link-add'], {
        text:
          result.value.status === 'exists'
            ? "This was already linked, so its reason wasn't changed."
            : 'Link saved.'
      })
      return
    }
    form.operationId = crypto.randomUUID()
    if (form.id && result.code === 'revision_conflict') {
      const row = at.items.find(({ association }) => association.id === form.id)
      row.association = result.current
      Object.assign(form, { revision: result.current.revision, changed: true })
      say('')
      draw()
      focus('link-purpose')
    } else if (form.id && result.code === 'not_found') {
      form.gone = true
      say('')
      draw()
      focus('link-cancel')
    } else {
      say(refusalMessage(result.code), true)
    }
  }

  function askToRemove({ id, revision }) {
    if (panel.isBusy()) {
      return
    }
    open.removing = { id, revision, operationId: crypto.randomUUID() }
    say('')
    draw()
    focus('link-confirm')
  }

  function keep() {
    const { id } = open.removing
    open.removing = null
    draw()
    focus(`link-remove-${id}`)
  }

  async function remove() {
    const at = open
    const { id, revision, operationId } = at.removing
    const result = await change('associations.unlink', {
      operationId,
      id,
      expectedRevision: revision
    })
    if (!result || open !== at) {
      return
    }
    at.removing = null
    const problem = { revision_conflict: LINK_CHANGED, not_found: LINK_REMOVED }[result.code]
    await showChange(at, ['link-add', 'link-close'], {
      text: result.ok ? 'Link removed.' : (problem ?? refusalMessage(result.code)),
      problem: !result.ok && result.code !== 'not_found'
    })
  }

  /** The rows name what they are linked to, so they are read again as well. */
  async function showChange(at, controls, { text, problem = false }) {
    if ((await read()) && open === at && (await load())) {
      focus(...controls)
      say(text, problem)
    }
  }

  const editor = {
    toggle,
    /** The open links, when they are those of this row or collection. */
    partFor: (subject) => (isOpenFor(subject) ? node : null),
    isOpenFor,
    holdsDraft,
    refresh() {
      if (open) {
        void load()
      }
    },
    focus: () => focus('link-save', 'link-cancel'),
    reset() {
      open = null
      draw()
    }
  }
  return editor
}
