import {
  button,
  element,
  field,
  form,
  group,
  meta,
  primary,
  reasons,
  statuses,
  t,
  words
} from './controls.js'
import { liveMarker } from './live-marker.js'

export function layoutPicker(board, select) {
  const picker = group('actions layout-picker')
  picker.setAttribute('role', 'group')
  picker.setAttribute('aria-label', t('Issue layout'))
  for (const [label, value] of [
    [t('List'), false],
    [t('Board'), true]
  ]) {
    const control = button(label, () => select(value))
    control.setAttribute('aria-pressed', String(board === value))
    picker.append(control)
  }
  return picker
}

export function issueBoard(items, open, move, selection = () => null) {
  const board = group('issue-board')
  const columns = new Map()
  for (const status of statuses) {
    const label = words(status)
    const count = items.filter((item) => item.status === status).length
    const column = element(
      'section',
      { 'aria-label': label, 'data-status': status },
      element('h2', {}, label, element('span', { class: 'mono muted' }, count))
    )
    columns.set(status, column)
    board.append(column)
  }
  for (const issue of items) {
    const card = element('article', { 'aria-label': issue.id })
    const title = button(
      [
        element('span', { class: 'mono muted' }, issue.id),
        element('strong', {}, issue.title),
        meta(
          words(issue.kind),
          issue.priority !== 'none' && words(issue.priority),
          issue.labels,
          liveMarker(issue.live)
        )
      ],
      () => open(issue.id),
      'board-title'
    )
    title.dataset.issue = issue.uid
    title.dataset.id = issue.id
    const options = statuses.filter((key) => key !== issue.status && key !== 'triage')
    const select = element(
      'select',
      {
        'aria-label': t('Move {id}', { id: issue.id }),
        change: () => choose(select.value)
      },
      element('option', { value: '' }, t('Move to…')),
      options.map((value) => element('option', { value }, words(value)))
    )
    const cancel = form(
      ({ reason }) => move(issue, 'canceled', reason),
      field('reason', t('Cancellation reason'), '', {
        required: true,
        choices: [['', t('Select reason')], ...reasons]
      }),
      group(
        'actions',
        primary(t('Save changes')),
        button(t('Cancel'), () => {
          cancel.hidden = true
          select.focus()
        })
      )
    )
    cancel.hidden = true
    function choose(status) {
      select.value = ''
      cancel.hidden = status !== 'canceled'
      if (!options.includes(status)) {
        return
      }
      if (!cancel.hidden) {
        cancel.reset()
        cancel.querySelector('select').focus()
      } else {
        move(issue, status)
      }
    }
    const grip = element('span', { class: 'drag-grip', 'aria-hidden': 'true' }, '⠿')
    grip.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) {
        return
      }
      grip.setPointerCapture(event.pointerId)
      card.classList.add('moving')
      const target = (pointer) => {
        const column = document
          .elementFromPoint(pointer.clientX, pointer.clientY)
          ?.closest('[data-status]')
        return board.contains(column ?? null) && options.includes(column.dataset.status)
          ? column
          : null
      }
      let highlighted
      grip.onpointermove = (pointer) => {
        highlighted?.classList.remove('drop-target')
        highlighted = target(pointer)
        highlighted?.classList.add('drop-target')
      }
      grip.onpointerup = (pointer) => {
        const status = target(pointer)?.dataset.status
        if (status) {
          choose(status)
        }
      }
      grip.onlostpointercapture = () => {
        card.classList.remove('moving')
        highlighted?.classList.remove('drop-target')
        grip.onpointerup = grip.onpointermove = grip.onlostpointercapture = null
      }
    })
    card.append(
      group('selectable-issue', selection(issue), title),
      group('actions', grip, select),
      cancel
    )
    columns.get(issue.status).append(card)
  }
  return board
}
