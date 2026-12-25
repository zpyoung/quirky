import type { ResourceViewReading } from './resource-views.js'

/** The few passive nodes that a resource view is made of. A read-only view renderer draws them all. */
export type ResourceViewNode =
  | { type: 'stack' | 'columns'; children: ResourceViewNode[] }
  | { type: 'section'; props: { title: string }; children: ResourceViewNode[] }
  | { type: 'callout'; props: { tone: 'info'; text: string } }
  | { type: 'stat'; props: { label: string; value: string; delta?: string } }
  | { type: 'kv'; props: { items: { key: string; value: string }[] } }
  | { type: 'table'; props: { columns: string[]; rows: string[][] } }

export type ResourceViewDisplay = {
  locale: string
  timeZone: string
  words: {
    /** Stands in for a value that is gone, withheld or unreadable. */
    missing: string
    /** Stands in for text while the view shows a sample. */
    sample: string
    yes: string
    no: string
    hiddenRows: (count: number) => string
  }
}

export function composeResourceView(
  view: Pick<ResourceViewReading, 'definition' | 'sources' | 'isSample'>,
  display: ResourceViewDisplay
): { title: string; root: ResourceViewNode }
