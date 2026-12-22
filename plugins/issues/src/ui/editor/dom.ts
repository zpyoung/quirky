import { element } from '../controls.js'

export type Option = readonly [value: string, label: string]

let sequence = 0
export const uniqueId = (prefix: string): string => `${prefix}-${(sequence += 1)}`

/** A labelled control with a slot for the problem the file has at `problem`. */
export function labelled(
  label: string,
  control: HTMLElement,
  extra: { problem?: string; hint?: string } = {}
): HTMLElement {
  control.setAttribute('aria-label', label)
  const row = element('div', { class: 'wf-field' }, element('span', {}, label), control)
  if (extra.hint) {
    row.append(element('small', {}, extra.hint))
  }
  if (extra.problem) {
    const id = uniqueId('wf-problem')
    control.setAttribute('aria-describedby', id)
    row.append(element('small', { class: 'wf-error', id, 'data-problem': extra.problem }))
  }
  return row
}

/**
 * Writes each field's message into its slot and marks the control invalid. Messages no field
 * claims go to the `*` slot, so none is lost.
 */
export function showFieldProblems(root: ParentNode, messages: ReadonlyMap<string, string>): void {
  const unclaimed = new Map(messages)
  for (const slot of root.querySelectorAll('[data-problem]')) {
    const key = slot.getAttribute('data-problem') ?? ''
    if (key === '*') {
      continue
    }
    unclaimed.delete(key)
    const message = messages.get(key) ?? ''
    slot.textContent = message
    const control = slot.parentElement?.querySelector(`[aria-describedby="${slot.id}"]`)
    control?.setAttribute('aria-invalid', String(message !== ''))
  }
  const rest = root.querySelector('[data-problem="*"]')
  if (rest) {
    rest.textContent = [...unclaimed.values()].join(' ')
  }
}

export function textInput(
  value: string,
  onInput: (next: string) => void,
  attributes: { placeholder?: string; suggestions?: readonly Option[] } = {}
): HTMLElement {
  const input = document.createElement('input')
  input.value = value
  input.placeholder = attributes.placeholder ?? ''
  input.addEventListener('input', () => onInput(input.value))
  if (!attributes.suggestions?.length) {
    return input
  }
  const list = element(
    'datalist',
    { id: uniqueId('wf-options') },
    attributes.suggestions.map(([key, label]) => element('option', { value: key }, label))
  )
  input.setAttribute('list', list.id)
  // kept inside the input so it is dropped with it on redraw
  input.append(list)
  return input
}

export function textArea(value: string, onInput: (next: string) => void): HTMLElement {
  const area = document.createElement('textarea')
  area.rows = 3
  area.value = value
  area.addEventListener('input', () => onInput(area.value))
  return area
}

export function selectInput(
  value: string,
  options: readonly Option[],
  onChange: (next: string) => void
): HTMLSelectElement {
  const select = document.createElement('select')
  const known = options.some(([key]) => key === value)
  for (const [key, label] of known ? options : [...options, [value, value] as const]) {
    select.append(new Option(label, key, false, key === value))
  }
  select.addEventListener('change', () => onChange(select.value))
  return select
}

export function numberInput(
  value: number,
  max: number,
  onCommit: (next: number) => void
): HTMLElement {
  const input = document.createElement('input')
  input.type = 'number'
  input.min = '1'
  input.max = String(max)
  input.value = String(value)
  input.addEventListener('change', () => {
    const parsed = Number(input.value)
    const next = Number.isSafeInteger(parsed) ? Math.min(max, Math.max(1, parsed)) : value
    input.value = String(next)
    onCommit(next)
  })
  return input
}

/** Comma separated names, committed on change so a trailing comma survives typing. */
export function listInput(
  value: readonly string[],
  onCommit: (next: string[]) => void
): HTMLElement {
  const input = document.createElement('input')
  input.value = value.join(', ')
  input.addEventListener('change', () =>
    onCommit(
      input.value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  )
  return input
}

export function checkbox(
  label: string,
  checked: boolean,
  onChange: (next: boolean) => void
): HTMLElement {
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  return element('label', { class: 'wf-check' }, input, element('span', {}, label))
}

/** Several choices from a short list; the selection keeps the list's order. */
export function checkGroup(
  label: string,
  options: readonly Option[],
  selected: readonly string[],
  onChange: (next: string[]) => void,
  problem?: string
): HTMLElement {
  const chosen = new Set(selected)
  const group = element(
    'fieldset',
    { class: 'wf-checks' },
    element('legend', {}, label),
    options.map(([key, text]) =>
      checkbox(text, chosen.has(key), (on) => {
        if (on) {
          chosen.add(key)
        } else {
          chosen.delete(key)
        }
        onChange(options.map(([value]) => value).filter((value) => chosen.has(value)))
      })
    )
  )
  if (problem) {
    group.append(element('small', { class: 'wf-error', 'data-problem': problem }))
  }
  return group
}
