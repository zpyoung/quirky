import { invoke } from '@quirky/plugin-sdk/panel'

function requestPage(projectKey, collectionId, { cursor, only, attention }) {
  return invoke(collectionId ? 'collections.read' : 'resources.list', {
    projectKey,
    ...(collectionId ? { id: collectionId } : {}),
    ...(cursor ? { cursor } : {}),
    ...(only ? { only } : {}),
    ...(attention ? { attention } : {})
  })
}

/** One resource with its place in the shown collection, if any, and everything that uses it. */
function rowsOf({ items, placements, associations, inherited, starts, health }) {
  return items.map((item) => {
    const { entry, membership } = item.entry ? item : { entry: item, membership: null }
    return {
      entry,
      membership,
      placements: placements.filter(({ resourceId }) => resourceId === entry.id),
      associations: associations.filter(({ subject }) => subject.id === entry.id),
      /** Links of the collections that it is in. */
      inherited: inherited.filter(({ resourceId }) => resourceId === entry.id),
      /** The newest work that was started from it. */
      starts: starts.filter(({ resourceId }) => resourceId === entry.id),
      /** What the last check found, whoever asked for it. */
      health: health.find(({ id }) => id === entry.id) ?? null
    }
  })
}

/**
 * Reads from `cursor`, or from the start, until it has `wanted` rows that pass `keep` or there are
 * no more.
 */
export async function readRows(
  projectKey,
  collectionId,
  { cursor, only, attention, wanted = 1, keep = () => true } = {}
) {
  let page = await requestPage(projectKey, collectionId, { cursor, only, attention })
  if (!page.ok) {
    return page
  }
  const { collection: shown = null, associations } = page.value
  const collection = shown && {
    ...shown,
    associations: associations.filter(({ subject }) => subject.id === shown.id)
  }
  const rows = new Map()
  const collect = ({ value }) => {
    for (const row of rowsOf(value).filter(keep)) {
      if (!rows.has(row.entry.id)) {
        rows.set(row.entry.id, row)
      }
    }
  }
  collect(page)
  while (page.value.nextCursor && rows.size < wanted) {
    const next = await requestPage(projectKey, collectionId, {
      cursor: page.value.nextCursor,
      attention
    })
    if (!next.ok) {
      break
    }
    page = next
    collect(page)
  }
  return {
    ok: true,
    value: { collection, rows: [...rows.values()], cursor: page.value.nextCursor }
  }
}
