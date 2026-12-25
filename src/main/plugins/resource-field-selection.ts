import { coversField } from '../../shared/plugins/live-resource-manifest'

type FieldValues = Readonly<Record<string, unknown>>

/** The permitted paths that a selection reaches, never more than either of them. */
export function selectedFields(
  permitted: readonly string[],
  selection: readonly string[]
): string[] {
  const paths = permitted.flatMap((field) =>
    selection.some((path) => coversField(path, field))
      ? [field]
      : selection.filter((path) => coversField(field, path))
  )
  return [...new Set(paths)]
}

/** Whether a path, one inside it or one around it was selected. */
export function touchesSelection(path: string, selection: readonly string[]): boolean {
  return selection.some((selected) => coversField(selected, path) || coversField(path, selected))
}

/** A record without the paths that weren't selected. Null when nothing is left of it. */
export function selectRecordFields(
  value: FieldValues,
  fields: readonly string[],
  parent = ''
): Record<string, unknown> | null {
  const entries = Object.entries(value).flatMap(([name, child]): [string, unknown][] => {
    const path = `${parent}${name}`
    if (fields.some((field) => coversField(field, path))) {
      return [[name, child]]
    }
    if (!fields.some((field) => coversField(path, field))) {
      return []
    }
    const nested = selectNested(child, fields, `${path}.`)
    return nested === undefined ? [] : [[name, nested]]
  })
  return entries.length > 0 ? Object.fromEntries(entries) : null
}

function isFieldValues(value: unknown): value is FieldValues {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function selectNested(child: unknown, fields: readonly string[], parent: string): unknown {
  if (child === null) {
    return null
  }
  if (Array.isArray(child)) {
    return child.map((item) =>
      isFieldValues(item) ? (selectRecordFields(item, fields, parent) ?? {}) : null
    )
  }
  return isFieldValues(child) ? (selectRecordFields(child, fields, parent) ?? undefined) : undefined
}
