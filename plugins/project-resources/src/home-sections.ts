import type { ResourceContext } from './approved-projects'
import { openWorkstreams } from './association-target'
import type { HomeSection } from './project-home'
import { recentRuns } from './recent-runs'

const SECTION_MS = 8000
const SHOWN = 10

type Listed = { items: object[]; total: number; isComplete: boolean }

/** Null when nobody answers for it in this project. */
const readers: Record<
  HomeSection,
  (context: ResourceContext, projectKey: string) => Promise<Listed | null>
> = {
  async workstreams(context, projectKey) {
    const open = await openWorkstreams(context, projectKey)
    return (
      open && {
        items: open.items
          .toSorted((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
          .map(({ id, name, status, updatedAt }) => ({
            id,
            name,
            status,
            updatedAt: updatedAt ?? null
          })),
        total: open.items.length,
        isComplete: open.isComplete
      }
    )
  },
  async sessions({ projectActivity }, projectKey) {
    const { sessions, total } = await projectActivity.sessions({ projectKey })
    const isComplete = sessions.every(({ state }) => state !== 'unknown')
    return { items: sessions, total, isComplete }
  },
  async decisions({ projectActivity }, projectKey) {
    const { decisions, total } = await projectActivity.decisions({ projectKey })
    return { items: decisions, total, isComplete: true }
  },
  runs: recentRuns
}

type SectionAnswer = {
  /** `partial` when part of it could not be told. `unavailable` never means that it is empty. */
  state: 'ready' | 'partial' | 'unavailable'
  /** When its owner was asked, in epoch milliseconds. */
  checkedAt: number
  items: object[]
  total: number
}

/** Asks one owner. It keeps nothing, so a refused or late answer can't leave an old one behind. */
export async function readSection(
  context: ResourceContext,
  projectKey: string,
  section: HomeSection
): Promise<SectionAnswer> {
  const checkedAt = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SECTION_MS)
  })
  const reading = readers[section](context, projectKey).catch(() => null)
  const listed = await Promise.race([reading, late])
  clearTimeout(timer)
  return listed
    ? {
        state: listed.isComplete ? 'ready' : 'partial',
        checkedAt,
        items: listed.items.slice(0, SHOWN),
        total: listed.total
      }
    : { state: 'unavailable', checkedAt, items: [], total: 0 }
}
