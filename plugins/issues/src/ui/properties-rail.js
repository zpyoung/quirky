import { conflictPicker } from './conflict-picker.js'
import {
  button,
  element,
  field,
  group,
  kinds,
  note,
  priorities,
  reasons,
  statuses,
  t,
  words
} from './controls.js'
import { inlineText } from './inline-text.js'
import { fieldText } from './issue-fields.js'

/** Each property saves on its own, so one change never carries another field with it. */
export function propertiesRail({ model, catalog, draftFor }) {
  const problem = element('div', {})
  const selects = new Map()

  async function save(label, patch, base, yours, revert) {
    problem.replaceChildren()
    const outcome = await model.save(patch, base)
    if (outcome.kind === 'error') {
      problem.replaceChildren(element('p', { role: 'alert', class: 'save-error' }, outcome.message))
      revert()
    } else if (outcome.kind === 'conflict') {
      const [name] = Object.keys(base)
      problem.replaceChildren(
        conflictPicker({
          label,
          yours,
          theirs:
            name === 'labels' ? fieldText(model.issue, name) : words(fieldText(model.issue, name)),
          keep: () =>
            void save(label, patch, { [name]: fieldText(model.issue, name) }, yours, revert),
          take: () => {
            problem.replaceChildren()
            revert()
          }
        })
      )
    }
  }

  function select(name, label, choices) {
    const node = field(name, label, fieldText(model.issue, name), { choices })
    const control = node.querySelector('select')
    const sync = () => {
      control.value = fieldText(model.issue, name)
      control.dataset.base = control.value
    }
    sync()
    selects.set(name, { control, sync })
    return node
  }
  const commit = (name, label, patch) => {
    const { control, sync } = selects.get(name)
    return save(label, patch, { [name]: control.dataset.base }, words(control.value), sync)
  }

  const status = select('status', t('Status'), statuses)
  const reason = select('cancelReason', t('Cancellation reason'), [
    ['', t('Select reason')],
    ...reasons
  ])
  const statusControl = status.querySelector('select')
  const reasonControl = reason.querySelector('select')
  statusControl.addEventListener('change', () => {
    reason.hidden = statusControl.value !== 'canceled'
    if (statusControl.value === 'canceled') {
      reasonControl.focus()
    } else {
      void commit('status', t('Status'), { status: statusControl.value })
    }
  })
  reasonControl.addEventListener('change', () => {
    if (reasonControl.value) {
      const name = model.issue.status === 'canceled' ? 'cancelReason' : 'status'
      void commit(name, t('Status'), { status: 'canceled', cancelReason: reasonControl.value })
    }
  })
  const priority = select('priority', t('Priority'), priorities)
  const kind = select('kind', t('Kind'), kinds)
  for (const [node, name, label] of [
    [priority, 'priority', t('Priority')],
    [kind, 'kind', t('Kind')]
  ]) {
    const control = node.querySelector('select')
    control.addEventListener('change', () => void commit(name, label, { [name]: control.value }))
  }

  const labelSummary = element('summary', {})
  const labelChoices = element('div', { class: 'stack' })
  const labels = element('details', { class: 'labels' }, labelSummary, labelChoices)
  let shownLabels
  function drawLabels() {
    const chosen = model.issue.labels.map((label) => label.name)
    shownLabels = fieldText(model.issue, 'labels')
    labelSummary.textContent = `${t('Labels')}: ${shownLabels || t('none')}`
    const names = [...new Set([...catalog.map((label) => label.name), ...chosen])]
    const apply = (next) =>
      save(t('Labels'), { labels: next }, { labels: shownLabels }, next.join(', '), drawLabels)
    const added = element('input', { 'aria-label': t('New label') })
    const add = () => {
      const name = added.value.trim()
      if (name && !chosen.includes(name)) {
        added.value = ''
        void apply([...chosen, name])
      }
    }
    added.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault()
        add()
      }
    })
    labelChoices.replaceChildren(
      ...names.map((name) => {
        const box = element('input', { type: 'checkbox', checked: chosen.includes(name) })
        box.addEventListener(
          'change',
          () => void apply(box.checked ? [...chosen, name] : chosen.filter((n) => n !== name))
        )
        return element('label', { class: 'check' }, box, name)
      }),
      group('actions', added, button(t('Add label'), add))
    )
  }
  drawLabels()

  const location = inlineText({
    label: t('Location'),
    placeholder: t('path or path:line'),
    read: () => fieldText(model.issue, 'location'),
    draft: draftFor('location'),
    commit: (text, base) => model.save({ location: text.trim() || null }, { location: base })
  })

  const sync = () => {
    // Choosing Canceled stays open until a reason is picked.
    const choosing = document.activeElement === reasonControl && model.issue.status !== 'canceled'
    for (const [name, { control, sync: reset }] of selects) {
      if (control.value === fieldText(model.issue, name)) {
        control.dataset.base = control.value
      } else if (document.activeElement !== control && !problem.firstChild && !choosing) {
        reset()
      }
    }
    reason.hidden = statusControl.value !== 'canceled'
    location.sync()
    if (
      shownLabels !== fieldText(model.issue, 'labels') &&
      !labelChoices.querySelector('input:not([type="checkbox"])')?.value
    ) {
      const focused = [...labelChoices.querySelectorAll('input')].indexOf(document.activeElement)
      drawLabels()
      labelChoices.querySelectorAll('input')[focused]?.focus()
    }
  }
  sync()

  const node = element(
    'div',
    { class: 'rail', role: 'group', 'aria-label': t('Properties') },
    status,
    reason,
    priority,
    kind,
    labels,
    group('stack', note(t('Location')), location.node),
    problem
  )
  return { node, sync, dispose: location.dispose }
}
