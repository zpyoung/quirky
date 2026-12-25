const MAX_ROWS = 50
const MAX_TEXT = 400
const HEADLINE_TEXT = 80
const SAMPLE_ROWS = 3
const SAMPLE_VALUES = { number: 3, money: 12_340_000, time: Date.UTC(2026, 0, 15, 9, 30) }

function isScalar(value) {
  return ['string', 'number', 'boolean'].includes(typeof value) && value !== ''
}

function clamp(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** The plain values at a path. An array on the way gives one for each of its items. */
function valuesAt(value, names) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => valuesAt(item, names))
  }
  const [name, ...rest] = names
  if (name === undefined) {
    return isScalar(value) ? [value] : []
  }
  return typeof value === 'object' && value !== null && Object.hasOwn(value, name)
    ? valuesAt(value[name], rest)
    : []
}

function formatted(value, format, currency, { locale, timeZone, words }) {
  if (format === 'text') {
    return typeof value === 'boolean' ? (value ? words.yes : words.no) : String(value)
  }
  if (format === 'time') {
    const at = new Date(value)
    return typeof value === 'boolean' || Number.isNaN(at.getTime())
      ? null
      : new Intl.DateTimeFormat(locale, {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone
        }).format(at)
  }
  const amount = typeof value === 'boolean' ? Number.NaN : Number(value)
  if (!Number.isFinite(amount)) {
    return null
  }
  if (format === 'number') {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(amount)
  }
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount / 1_000_000)
  } catch {
    // The provider's currency isn't a code that this device knows.
    return null
  }
}

/**
 * Turns an open view into the nodes of an ordinary read-only view. It only copies text and numbers
 * into fixed templates, and says so wherever there is nothing to copy.
 */
export function composeResourceView({ definition, sources, isSample }, display) {
  const { words, locale } = display
  const records = new Map(sources.map(({ id, records: held }) => [id, held]))

  const textIn = (record, { field, format = 'text', currency }) => {
    if (isSample) {
      return format === 'text'
        ? words.sample
        : formatted(SAMPLE_VALUES[format], format, 'USD', display)
    }
    const unit = currency && valuesAt(record, currency.split('.'))[0]
    const texts = valuesAt(record, field.split('.')).flatMap(
      (value) => formatted(value, format, unit, display) ?? []
    )
    return texts.length > 0 ? texts.join(', ') : null
  }
  const recordOf = ({ source, record }) =>
    records.get(source)?.find(({ id }) => id === record)?.value
  const text = (binding, max = MAX_TEXT) =>
    clamp(textIn(recordOf(binding), binding) ?? words.missing, max)
  const section = (label, children) => ({ type: 'section', props: { title: label }, children })

  const progress = ({ label, done, total }) => {
    const [part, whole] = isSample
      ? [3, 5]
      : [done, total].map((binding) =>
          Number(valuesAt(recordOf(binding), binding.field.split('.'))[0] ?? Number.NaN)
        )
    if (!Number.isFinite(part) || !Number.isFinite(whole) || part < 0 || whole <= 0) {
      return { type: 'stat', props: { label, value: words.missing } }
    }
    const count = new Intl.NumberFormat(locale)
    const share = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
    return {
      type: 'stat',
      props: {
        label,
        value: clamp(`${count.format(part)} / ${count.format(whole)}`, HEADLINE_TEXT),
        delta: share.format(Math.min(part / whole, 1))
      }
    }
  }

  const table = ({ label, source, records: start, columns }) => {
    const found = isSample
      ? Array.from({ length: SAMPLE_ROWS }, () => ({ value: {} }))
      : (records.get(source) ?? []).filter(({ id }) => id.startsWith(start))
    if (found.length === 0) {
      return section(label, [{ type: 'callout', props: { tone: 'info', text: words.missing } }])
    }
    const rows = found
      .slice(0, MAX_ROWS)
      .map(({ value }) =>
        columns.map((column) => clamp(textIn(value, column) ?? words.missing, MAX_TEXT))
      )
    const hidden = found.length - rows.length
    return section(label, [
      { type: 'table', props: { columns: columns.map((column) => column.label), rows } },
      ...(hidden > 0
        ? [{ type: 'callout', props: { tone: 'info', text: words.hiddenRows(hidden) } }]
        : [])
    ])
  }

  const node = (block) => {
    switch (block.template) {
      case 'note':
        return { type: 'callout', props: { tone: 'info', text: block.text } }
      case 'metric':
        return {
          type: 'stat',
          props: {
            label: block.label,
            value: text(block.value, HEADLINE_TEXT),
            ...(block.detail ? { delta: text(block.detail, HEADLINE_TEXT) } : {})
          }
        }
      case 'progress':
        return progress(block)
      case 'facts':
        return section(block.label, [
          {
            type: 'kv',
            props: {
              items: block.items.map(({ label, value }) => ({ key: label, value: text(value) }))
            }
          }
        ])
      case 'table':
        return table(block)
      case 'columns':
        return { type: 'columns', children: block.blocks.map(node) }
      case 'section':
        return section(block.label, block.blocks.map(node))
    }
  }
  return {
    title: definition.title,
    root: { type: 'stack', children: definition.blocks.map(node) }
  }
}
