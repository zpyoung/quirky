import { translate } from '@/i18n/i18n'

function filterValuesSummary(
  values: string[],
  countText: (count: number) => string
): string | null {
  return values.length > 1 ? countText(values.length) : (values[0] ?? null)
}

export function filterLabelsValue(labels: string[]): string | null {
  return filterValuesSummary(labels, (count) =>
    count === 1
      ? translate('auto.components.github.PRFilterSections.labelCount_one', '{{count}} label', {
          count
        })
      : translate('auto.components.github.PRFilterSections.labelCount_other', '{{count}} labels', {
          count
        })
  )
}

export function filterAuthorsValue(authors: string[]): string | null {
  return filterValuesSummary(authors, (count) =>
    count === 1
      ? translate('auto.components.github.PRFilterSections.authorCount_one', '{{count}} author', {
          count
        })
      : translate(
          'auto.components.github.PRFilterSections.authorCount_other',
          '{{count}} authors',
          { count }
        )
  )
}
