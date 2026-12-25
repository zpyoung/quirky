import { el } from './element.js'

export function field(id, label, control) {
  control.id = id
  control.dataset.focus = `field:${id}`
  return el('div', {}, el('label', { for: id }, label), control)
}

export function choice(options, selected, attributes = {}) {
  const select = el(
    'select',
    attributes,
    options.map(([value, text]) => el('option', { value }, text))
  )
  select.value = selected ?? ''
  return select
}

export function checkbox(id, label, checked, disabled = false) {
  return el(
    'label',
    { for: id, class: 'choice' },
    el('input', { type: 'checkbox', id, checked, disabled }),
    label
  )
}

const fieldFor = (id) => document.getElementById(id)
export const textOf = (id) => fieldFor(id).value.trim()
export const isChecked = (id) => fieldFor(id).checked

/** The browser says what is wrong, in the reader's language, next to the field. */
export const areValid = (...ids) => ids.every((id) => fieldFor(id).reportValidity())

/** The local time a `datetime-local` field expects. */
export function localTime(at = Date.now()) {
  const date = new Date(at)
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  return date.toISOString().slice(0, 16)
}

export const newOperationId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

/** Dollars or another currency as millionths, without going through a float. */
export function toMicros(text) {
  const [whole, fraction = ''] = text.split('.')
  return BigInt(whole + fraction.padEnd(6, '0')).toString()
}
export function fromMicros(micros) {
  const digits = micros.padStart(7, '0')
  return `${digits.slice(0, -6)}.${digits.slice(-6).replace(/0{1,4}$/, '')}`
}
