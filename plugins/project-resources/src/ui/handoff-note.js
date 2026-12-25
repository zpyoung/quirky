import { button, element } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'
import { editorKeys } from './row-prompts.js'

const FIELDS = [
  { key: 'lastOutcome', name: 'Last outcome' },
  { key: 'nextStep', name: 'Next step' }
]
const LIMIT = '2000'

/** What the last person here left for the next one. Only this form ever changes it. */
export function createHandoffNote(panel) {
  const { t, language, state, say, change } = panel
  const node = element('section', { id: 'handoff', 'aria-label': t('Handoff note') })
  let note = null
  /** `{values, revision, changed, operationId}`. */
  let open = null
  /** A form to open again once its note is read. */
  let kept = null

  const control = (name) => node.querySelector(`[data-control="${name}"]`)
  const holdsDraft = () =>
    Boolean(open && FIELDS.some(({ key }) => open.values[key] !== (note?.[key] ?? '')))

  function start({ values, revision, changed = false }) {
    open = { values, revision, changed, operationId: crypto.randomUUID() }
  }

  function begin() {
    start({
      values: { lastOutcome: note.lastOutcome ?? '', nextStep: note.nextStep ?? '' },
      revision: note.revision
    })
    say('')
    draw()
    control('nextStep').focus()
  }

  function close() {
    if (panel.isBusy()) {
      return
    }
    open = null
    draw()
    control('edit-note')?.focus()
  }

  async function save() {
    const sent = open
    const result = await change('home.note', {
      operationId: sent.operationId,
      expectedRevision: sent.revision,
      lastOutcome: sent.values.lastOutcome.trim() || null,
      nextStep: sent.values.nextStep.trim() || null
    })
    if (!result || open !== sent) {
      return
    }
    if (result.ok) {
      note = result.value.note
      open = null
      draw()
      control('edit-note').focus()
      say('Handoff note saved.')
    } else if (result.code === 'revision_conflict') {
      note = result.current
      start({ values: sent.values, revision: note.revision, changed: true })
      say('')
      draw()
      control('save-note').focus()
    } else {
      sent.operationId = crypto.randomUUID()
      say(refusalMessage(result.code), true)
    }
  }

  function field({ key, name }) {
    const input = element('textarea', {
      rows: '3',
      maxlength: LIMIT,
      'data-control': key,
      input: () => {
        open.values[key] = input.value
        open.operationId = crypto.randomUUID()
      },
      keydown: editorKeys(() => void save(), close)
    })
    input.value = open.values[key]
    return element('label', { class: 'field' }, element('span', {}, t(name)), input)
  }

  function written() {
    if (!note) {
      return []
    }
    const said = FIELDS.filter(({ key }) => note[key]).map(({ key, name }) =>
      element('p', { class: 'detail' }, element('span', {}, t(name)), ' ', note[key])
    )
    if (said.length === 0) {
      return [
        element(
          'p',
          { class: 'hint' },
          t('No handoff note yet. Say how the last work ended and what comes next.')
        )
      ]
    }
    const time = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
    return [
      ...said,
      element('p', { class: 'meta' }, t('Edited {time}', { time: time.format(note.editedAt) }))
    ]
  }

  function draw() {
    const heading = element('h2', {}, t('Handoff note'))
    if (!open) {
      const edit =
        note && state.canEdit
          ? button(t('Edit handoff note'), 'edit-note', begin, { class: 'quiet' })
          : null
      node.replaceChildren(element('div', { class: 'row' }, heading, edit ?? ''), ...written())
      return
    }
    node.replaceChildren(
      heading,
      ...(open.changed
        ? [
            element(
              'p',
              { class: 'problem', role: 'alert' },
              t('This note changed somewhere else. Your text is kept. Save again to use it.')
            ),
            ...written()
          ]
        : []),
      element(
        'div',
        { class: 'form' },
        ...FIELDS.map(field),
        element(
          'div',
          { class: 'actions' },
          button(t('Save'), 'save-note', () => void save(), { class: 'primary' }),
          button(t('Cancel'), 'cancel-note', close, { class: 'quiet' })
        )
      )
    )
  }

  return {
    node,
    holdsDraft,
    focus: () => control('save-note')?.focus(),
    /** Shows what the owning host has now, or nothing. An open form keeps its text and focus. */
    show(read) {
      const isUntouched = open && !holdsDraft()
      const isSame = note?.revision === read?.revision
      note = read
      const form = note && kept?.key === state.key && state.canEdit ? kept : null
      if (note) {
        kept = null
      }
      if (form && !open) {
        start(form)
        draw()
      } else if (isUntouched ? !isSame : !holdsDraft()) {
        open = null
        draw()
      }
    },
    reset() {
      note = null
      open = null
      draw()
    },
    capture: () => (holdsDraft() ? { values: open.values, revision: open.revision } : null),
    restore(form, key) {
      const { values, revision } = form ?? {}
      if (
        Number.isInteger(revision) &&
        FIELDS.every(({ key }) => typeof values?.[key] === 'string')
      ) {
        kept = { key, values, revision }
      }
    }
  }
}
