import { CollectionStore } from '../store/collection-store'
import { MembershipStore } from '../store/membership-store'
import { ResourceStore } from '../store/resource-store'
import { inTransaction, openResourcesDb } from '../store/resources-db'
import type { ResourceSource } from '../resource-entry'
import { APP, NOTES, TWIN } from './command-caller'

/** Only in places that a search of the app and the notes must never read, count or name. */
export const HIDDEN = 'classified'

/**
 * 2,000 entries for one host, saved in bursts that share a time. Both hosts get the same links and
 * names. Returns the IDs that `runner` must find in the app and the notes, in order.
 */
export function seedSearchFixture(directory: string, hostName: string): string[] {
  const found: { id: string; at: number }[] = []
  const db = openResourcesDb(directory)
  try {
    inTransaction(db, () => {
      for (let index = 0; index < 2000; index += 1) {
        const projectKey = [APP, NOTES, TWIN, APP][index % 4]!
        const at = 1790000000000 + Math.floor(index / 100)
        const scope = { db, projectKey, now: () => at }
        const hidden = projectKey === TWIN
        const matches = index % 7 !== 0
        const { subjectId } = new ResourceStore(scope).save({
          source: sourceOf(index, hidden),
          label: hidden ? `Runner ${HIDDEN} ${hostName}` : matches ? 'Runner log' : 'Other page',
          provenance: { savedFrom: 'desktop' }
        })
        if (matches && !hidden) {
          found.push({ id: subjectId, at })
        }
        if (index % 50 === 2) {
          const collections = new CollectionStore(scope)
          const collectionId = collections.create(`Collection ${index}${hidden ? HIDDEN : ''}`)
          new MembershipStore(scope, collections).add(collectionId, 1, [
            {
              resourceId: subjectId,
              purpose: hidden ? `Runner ${HIDDEN}` : 'Baseline',
              label: null,
              note: hidden ? HIDDEN : null
            }
          ])
        }
      }
    })
  } finally {
    db.close()
  }
  return found.toSorted((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1)).map(({ id }) => id)
}

function sourceOf(index: number, hidden: boolean): ResourceSource {
  const identity = `fixture-${index}`
  if (hidden) {
    return { kind: 'snippet', identity, name: HIDDEN, text: `Runner ${HIDDEN} ${index}` }
  }
  if (index % 5 === 0) {
    return {
      kind: 'workspace-path',
      identity,
      name: `docs/${index}.md`,
      path: `docs/${index}.md`,
      workspaceKey: `worktree:repo-app::/${HIDDEN}/${index}`
    }
  }
  if (index % 5 === 1) {
    return {
      kind: 'external-item',
      identity,
      name: `report-${index}.pdf`,
      item: 'file',
      handle: `${HIDDEN}-${index}`
    }
  }
  const page = `example.com/${index % 40}`
  return { kind: 'link', identity, name: page, url: `https://${page}` }
}
