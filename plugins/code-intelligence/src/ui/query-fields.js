import { SURFACES, surfaceName, TRANSPORT_NAMES } from './item-wording.js'
import { element } from './panel-element.js'

const NAMES = ['direction', 'transport', 'affected', 'entry']

export const EMPTY_QUERY = {
  text: '',
  transport: null,
  affected: null,
  entry: null,
  direction: null
}

/** The parts of a query the user can see and change, whoever filled them in. */
export function createQueryFields(root, resolved, { t, changed }) {
  const fields = Object.fromEntries(NAMES.map((name) => [name, root.querySelector(`#${name}`)]))
  const option = (value, text) => element('option', { value }, text)
  let plugins = []

  function fill(query) {
    const surfaces = [...SURFACES, ...plugins.map((name) => `plugin:${name}`)]
    const values = Object.fromEntries(NAMES.map((name) => [name, query?.[name] ?? '']))
    fields.direction.replaceChildren(
      option('', t('Both ways')),
      option('used_by', t('Used by')),
      option('leads_to', t('Leads to'))
    )
    fields.transport.replaceChildren(
      option('', t('Any')),
      ...Object.entries(TRANSPORT_NAMES).map(([value, name]) => option(value, t(name)))
    )
    for (const name of ['affected', 'entry']) {
      // A saved query can name a plugin that this index no longer has.
      const offered = new Set([...surfaces, ...(values[name] ? [values[name]] : [])])
      fields[name].replaceChildren(
        option('', t('Anywhere')),
        ...[...offered].map((surface) => option(surface, surfaceName(t, surface)))
      )
    }
    for (const [name, value] of Object.entries(values)) {
      fields[name].value = value
    }
  }

  for (const field of Object.values(fields)) {
    field.addEventListener('change', changed)
  }
  fill(null)

  return {
    values: () =>
      Object.fromEntries(
        Object.entries(fields).map(([name, field]) => [name, field.value || null])
      ),
    /** Shows a query, so the user sees what a question was taken to mean. */
    show(query, known) {
      plugins = known
      fill(query)
      resolved.hidden = !query?.text
      resolved.textContent = query?.text
        ? t('Names, files and functions with: {words}', { words: query.text })
        : ''
    }
  }
}
