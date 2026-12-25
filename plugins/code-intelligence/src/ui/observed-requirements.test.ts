import { afterEach, expect, it, vi } from 'vitest'
import { createObservedRequirements } from './observed-requirements.js'

const LINK = { mappingId: 'm1', counts: true, expects: { rule: 'once' }, reason: null }
const ROW = {
  scope: { objectiveId: 'watcher-1' },
  requirementId: 'R1',
  scenarioId: 'SC-1',
  links: [LINK],
  linksOmitted: 0
}
const LIST = {
  versions: { workspaceId: 'worktree:w1' },
  generationId: 'g1',
  objectiveId: 'watcher-1',
  approvalRevision: 1,
  rows: [ROW],
  links: [LINK]
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** A host with one run that disagrees with the rule, which a test can erase or make unreadable. */
function followed() {
  const host = {
    runs: [{ approvalId: 'run-1' }],
    canList: true,
    clock: 0,
    /** Holds the next answers about runs back. */
    held: Promise.resolve()
  }
  vi.spyOn(performance, 'now').mockImplementation(() => host.clock)
  const ask = async (command: string) => {
    if (command === 'explorer.runs') {
      return host.canList ? { status: 'ok', runs: [...host.runs] } : null
    }
    await host.held
    host.clock += 3_000
    const counterexamples = host.runs.map(({ approvalId }) => approvalId)
    return {
      status: 'ok',
      rules: { total: 1 },
      scenarios: [
        { requirementId: 'R1', scenarioId: 'SC-1', rule: { mappingId: 'm1' }, counterexamples }
      ],
      findings: counterexamples.map((id) => ({ id })),
      omitted: { scenarios: 0 }
    }
  }
  const observed = createObservedRequirements({ ask, askPlain: ask, changed: () => {} })
  return { host, observed, shown: () => JSON.stringify(observed.of(ROW)) }
}

it('drops an erased run at once, also while the next answer takes long', async () => {
  const { host, observed, shown } = followed()
  await observed.follow(LIST)
  expect(shown()).toContain('run-1')
  expect(observed.disagreements()).toHaveLength(1)

  host.runs = []
  const next = Promise.withResolvers<void>()
  host.held = next.promise
  const following = observed.follow({ ...LIST, approvalRevision: 2 })
  await vi.waitFor(() => expect(observed.of(ROW)).toEqual({ state: 'loading' }))
  expect(observed.disagreements()).toEqual([])
  next.resolve()
  await following
  expect(shown()).not.toContain('run-1')
})

it('keeps no old answer while the list of runs can not be read, however often it looks', async () => {
  const { host, observed, shown } = followed()
  host.canList = false
  await observed.follow(LIST)
  expect(shown()).toContain('run-1')
  // Erased while nobody can say so, and long before a slow question is asked again on its own.
  host.runs = []
  host.clock += 15_000
  await observed.recheck()
  expect(shown()).not.toContain('run-1')
})
