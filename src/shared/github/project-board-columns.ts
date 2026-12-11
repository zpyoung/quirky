import { EMPTY_PROJECT_GROUP_KEY, groupRowsByField } from './project-group-sort'
import type {
  GitHubProjectField,
  GitHubProjectFieldMutationValue,
  GitHubProjectRow,
  GitHubProjectView
} from './project-types'

export type ProjectBoardColumn = {
  /** Stable key for rendering the column across updates. */
  key: string
  label: string
  /** GitHub's single-select color token, if available. */
  color: string | null
  /** Null clears the field on drop. Undefined makes the column read-only. */
  dropValue: GitHubProjectFieldMutationValue | null | undefined
  rows: GitHubProjectRow[]
}

export function resolveBoardColumnField(view: GitHubProjectView): GitHubProjectField | null {
  const grouping = view.verticalGroupByFields?.[0]
  if (grouping?.kind === 'single-select' || grouping?.kind === 'iteration') {
    return grouping
  }

  // Older hosts can omit vertical grouping. Use GitHub's Status default when available.
  let firstSelect: GitHubProjectField | null = null
  for (const field of view.fields) {
    if (field.kind === 'single-select') {
      if (/^status$/i.test(field.name)) {
        return field
      }
      firstSelect ??= field
    }
  }
  return firstSelect
}

/** Includes every configured option, followed by read-only leftovers and the unset column. */
export function buildBoardColumns(
  field: GitHubProjectField,
  rowsInOrder: GitHubProjectRow[]
): ProjectBoardColumn[] {
  const groups = new Map<string, GitHubProjectRow[]>()
  const buckets = groupRowsByField(field, rowsInOrder)
  for (const bucket of buckets) {
    groups.set(bucket.key, bucket.rows)
  }
  const columns: ProjectBoardColumn[] = []
  const addColumn = (
    key: string,
    label: string,
    color: string | null,
    dropValue: ProjectBoardColumn['dropValue']
  ): void => {
    columns.push({ key, label, color, dropValue, rows: groups.get(key) ?? [] })
    groups.delete(key)
  }

  if (field.kind === 'single-select') {
    for (const { id, name, color } of field.options) {
      addColumn(id, name, color || null, { kind: 'single-select', optionId: id })
    }
  } else if (field.kind === 'iteration') {
    for (const { id, title } of field.iterations) {
      addColumn(id, title, null, { kind: 'iteration', iterationId: id })
    }
  }

  // rows for deleted options stay visible but must not accept drops.
  for (const { key, label, rows } of buckets) {
    if (key !== EMPTY_PROJECT_GROUP_KEY && groups.has(key)) {
      columns.push({ key, label, color: null, dropValue: undefined, rows })
    }
  }
  // non-select fields must never expose clear-only drop targets.
  const canClear = field.kind === 'single-select' || field.kind === 'iteration'
  addColumn(EMPTY_PROJECT_GROUP_KEY, `No ${field.name}`, null, canClear ? null : undefined)
  return columns
}
