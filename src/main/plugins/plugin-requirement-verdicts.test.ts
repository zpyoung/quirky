import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { approvedRequirementsReadResult } from '../../shared/plugins/approved-requirements'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { createRequirementTrackingHost } from '../fork-heimdall-objective/requirement-tracking-test-host'
import {
  approvedRequirementsReader,
  explorerManifest,
  FOLDER,
  MAIN_WORKTREE,
  PLUGIN,
  REQUIRES
} from './approved-requirements-reader.test-fixture'
import { approvedRequirementsOwner } from './plugin-approved-requirements-owner'
import { portOf, UNDO_TURN_FIXTURES } from './undo-turn-approved-scope.test-fixture'
import {
  answered,
  LATER_EDIT,
  plannedUndoTurn,
  recordedVerdicts,
  TURN_CARD,
  UNPLANNED,
  verdictsFixtureText,
  type VerdictCase
} from './undo-turn-verdicts.test-fixture'

vi.mock('electron', () => ({}))

const cleanups: (() => unknown)[] = []
const temporaryDirectories: string[] = []
const recordedDirectories: string[] = []
let recorded: Awaited<ReturnType<typeof recordedVerdicts>>

const remove = (directories: string[]) =>
  Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )

beforeAll(async () => {
  recorded = await recordedVerdicts(recordedDirectories)
})

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await remove(temporaryDirectories)
})

afterAll(() => remove(recordedDirectories))

const verdictOf = (name: VerdictCase, id: string) =>
  recorded.cases[name]!.requirements.find((entry) => entry.id === id)!

/** A reviewed objective whose files are only read once the test lets go. */
async function heldReading() {
  const objective = await plannedUndoTurn(temporaryDirectories)
  const { host } = objective
  cleanups.push(() => host.close())
  await objective.review()
  const begun = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const reader = await approvedRequirementsReader(
    portOf(host, { worktreeId: MAIN_WORKTREE }, async () => {
      begun.resolve()
      await held.promise
      return host.target
    }),
    { cleanups, temporaryDirectories }
  )
  return { ...objective, reader, begun: begun.promise, release: held.resolve }
}

describe('what a plugin is told about each requirement', () => {
  it('writes the verdicts that the Code Intelligence tests read', async () => {
    const scope: { revisions: unknown[] } = JSON.parse(
      await readFile(join(UNDO_TURN_FIXTURES, 'approved-scope.json'), 'utf8')
    )
    const approved = approvedRequirementsReadResult.parse(scope.revisions.at(-1))
    const named = (requirements: readonly { id: string; digest: string }[]) =>
      requirements.map(({ id, digest }) => [id, digest])
    for (const answer of Object.values(recorded.cases)) {
      expect({ ...answer, requirements: named(answer.requirements) }).toMatchObject({
        objectiveId: approved.state === 'ok' && approved.objectiveId,
        revision: 3,
        requirements: approved.state === 'ok' && named(approved.requirements)
      })
    }
    await expect(verdictsFixtureText(recorded)).toMatchFileSnapshot(
      join(UNDO_TURN_FIXTURES, 'verdicts.json')
    )
  })

  it.each([
    ['met', 'met', 'met', false, 'applies', []],
    ['edited', 'unverified', 'met', false, 'stale', ['input_changed']],
    ['restored', 'met', 'met', false, 'applies', []],
    ['late', 'unverified', 'met', true, 'stale', ['input_changed']],
    [
      'lateRestored',
      'unverified',
      'met',
      true,
      'unavailable',
      ['status_unavailable', 'inputs_changed_during_review']
    ],
    ['lateAfterPass', 'unverified', 'met', false, 'stale', ['input_changed']],
    ['missingRun', 'unverified', null, false, 'unavailable', ['missing_result']],
    [
      'partial',
      'partial',
      'partial',
      false,
      'not-certifying',
      ['status_failed', 'requirement_partial']
    ],
    [
      'missing',
      'missing',
      'missing',
      false,
      'not-certifying',
      ['status_failed', 'requirement_missing']
    ],
    [
      'unsure',
      'unverified',
      'unverified',
      false,
      'unavailable',
      ['status_unavailable', 'requirement_unverified']
    ],
    ['planChanged', 'unverified', 'met', false, 'stale', ['test_changed']],
    ['configChanged', 'unverified', 'met', false, 'stale', ['config_changed']],
    ['corrected', 'unverified', 'missing', false, 'stale', ['attempt_superseded']],
    [
      'unreadable',
      'unverified',
      'met',
      false,
      'unavailable',
      ['current_input_unavailable', 'workspace_unreadable']
    ]
  ] as const)(
    'passes on the verifier’s own judgement when it is %s',
    (name, verdict, wasRecorded, late, applicability, reasons) => {
      expect(verdictOf(name, LATER_EDIT)).toMatchObject({
        planned: 'planned',
        verdict,
        recorded: wasRecorded,
        late,
        applicability,
        reasons
      })
    }
  )

  it('keeps naming the same review while its files change and come back', () => {
    const met = verdictOf('met', LATER_EDIT)
    const edited = verdictOf('edited', LATER_EDIT)
    expect(edited).toMatchObject({ evidenceId: met.evidenceId, tested: met.tested })
    expect(edited.inputDigest).not.toBe(met.inputDigest)
    expect(verdictOf('restored', LATER_EDIT)).toEqual(met)
    expect(verdictOf('lateAfterPass', LATER_EDIT).evidenceId).toBe(met.evidenceId)
    expect(recorded.earlierReviews).toMatchObject({
      requirements: [{ id: LATER_EDIT, evidenceId: met.evidenceId }],
      history: {
        entries: [{ recorded: 'met', late: true, aboutCurrentText: true }],
        earlierOmitted: 0
      }
    })
  })

  it('lets a pass count for its own requirement only, and a task for none', () => {
    expect(verdictOf('edited', TURN_CARD)).toEqual(verdictOf('met', TURN_CARD))
    expect(verdictOf('missing', 'R3').verdict).toBe('met')
    expect(verdictOf('missingRun', LATER_EDIT)).toMatchObject({
      planned: 'planned',
      evidenceId: null,
      tested: null
    })
    expect(verdictOf('met', UNPLANNED)).toMatchObject({ planned: 'uncovered', verdict: 'met' })
  })

  it('says how the files were read, and never what the reviewer wrote or who it was', () => {
    const { cases } = recorded
    expect(cases.missingRun!.workspaceRead).toBe('not_needed')
    expect(cases.edited!.workspaceRead).toBe('yes')
    expect(cases.unreadable!.workspaceRead).toBe('failed')
    expect(verdictOf('unreadable', LATER_EDIT).inputDigest).toBeNull()
    expect(JSON.stringify(recorded)).not.toMatch(
      /Tried the scenario|undo-turn\.ts|turn-card\.ts|member|findingId|cause|repair|quirky-requirements/
    )
  })

  it('lists the ten newest other reviews, and says which were about an earlier wording', async () => {
    const { host, review, release, reader } = await heldReading()
    release()
    for (let count = 2; count <= 11; count += 1) {
      await review()
    }
    host.rescope({ op: 'correct', id: LATER_EDIT, text: 'SC-3: Keep every later edit.' })
    await review('partial')

    const answer = answered(await reader.verdicts(host.watcherId, { requirementId: LATER_EDIT }))
    expect(answer.requirements).toMatchObject([{ id: LATER_EDIT, verdict: 'partial' }])
    const { entries, earlierOmitted } = answer.history!
    expect(entries).toHaveLength(10)
    expect(earlierOmitted).toBe(1)
    expect(new Set(entries.map(({ aboutCurrentText }) => aboutCurrentText))).toEqual(
      new Set([false])
    )
    const times = entries.map(({ observedAtMs }) => observedAtMs)
    expect(times).toEqual(times.toSorted((left, right) => right - left))
    expect(await reader.verdicts(host.watcherId, { requirementId: 'R99' })).toMatchObject({
      requirements: [],
      history: { entries: [], earlierOmitted: 0 }
    })
  })
})

describe('what happens while the files are read', () => {
  it('includes a review that ended meanwhile', async () => {
    const { host, review, reader, begun, release } = await heldReading()
    const asking = reader.verdicts(host.watcherId, { requirementId: LATER_EDIT })
    await begun
    await review('missing')
    release()
    expect(await asking).toMatchObject({
      workspaceRead: 'yes',
      requirements: [{ verdict: 'missing', recorded: 'missing', applicability: 'not-certifying' }],
      history: { entries: [{ recorded: 'met' }] }
    })
  })

  it('doesn’t call a wording verified that was approved meanwhile', async () => {
    const { host, reader, begun, release } = await heldReading()
    const asking = reader.verdicts(host.watcherId)
    await begun
    host.rescope({ op: 'correct', id: LATER_EDIT, text: 'SC-3: Keep every later edit.' })
    release()
    const answer = answered(await asking)
    expect(answer.revision).toBe(4)
    expect(answer.requirements.find(({ id }) => id === LATER_EDIT)).toMatchObject({
      planned: 'outdated',
      verdict: 'unverified',
      recorded: 'met',
      reasons: ['requirement_changed']
    })
    expect(answer.requirements.find(({ id }) => id === TURN_CARD)?.verdict).toBe('met')
  })

  it('answers nothing once the grant ended', async () => {
    const { host, reader, begun, release } = await heldReading()
    const asking = reader.verdicts(host.watcherId)
    await begun
    reader.grants[PLUGIN] = [FOLDER]
    release()
    await expect(asking).rejects.toThrow(/^scope_denied$/)
  })

  it('verifies nothing with the files of a worktree that was removed', async () => {
    const { host, reader, begun, release } = await heldReading()
    const asking = reader.verdicts(host.watcherId)
    await begun
    reader.catalog.worktrees.shift()
    release()
    const answer = answered(await asking)
    expect(answer).toMatchObject({ workspaceId: null, workspaceRead: 'failed' })
    expect(new Set(answer.requirements.map(({ verdict }) => verdict))).toEqual(
      new Set(['unverified'])
    )
  })

  it('stops waiting for a workspace that takes too long, and calls nothing verified', async () => {
    const { host, reader, begun } = await heldReading()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asking = reader.verdicts(host.watcherId, { requirementId: LATER_EDIT })
    await begun
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await asking).toMatchObject({
      workspaceRead: 'timed_out',
      requirements: [
        {
          verdict: 'unverified',
          recorded: 'met',
          reasons: ['current_input_unavailable', 'workspace_unreadable']
        }
      ]
    })
  })
})

describe('who may ask for verdicts', () => {
  it('needs the extension beside the contract it extends', async () => {
    const objective = await plannedUndoTurn(temporaryDirectories)
    cleanups.push(() => objective.host.close())
    const { 'approvedRequirements.verdicts': _, ...requires } = REQUIRES
    const reader = await approvedRequirementsReader(
      portOf(objective.host, { worktreeId: MAIN_WORKTREE }),
      { cleanups, temporaryDirectories, requires }
    )
    expect(await reader.read(objective.host.watcherId)).toMatchObject({ state: 'ok' })
    await expect(reader.verdicts(objective.host.watcherId)).rejects.toThrow('unsupported_contract')

    const { approvedRequirements: __, ...withoutBase } = REQUIRES
    const parsed = pluginManifestSchema.safeParse(explorerManifest(withoutBase))
    expect(parsed.error?.issues.map(({ message }) => message)).toContain(
      'approvedRequirements.verdicts@1 requires approvedRequirements@1'
    )
  })

  it('refuses a foreign and an unknown objective in the same words', async () => {
    const { host } = await plannedUndoTurn(temporaryDirectories)
    cleanups.push(() => host.close())
    const reader = await approvedRequirementsReader(
      portOf(host, { worktreeId: 'elsewhere::/src/other', repoId: 'elsewhere' }),
      { cleanups, temporaryDirectories }
    )
    for (const objectiveId of [host.watcherId, 'missing']) {
      await expect(reader.verdicts(objectiveId)).rejects.toThrow(/^scope_denied$/)
    }
  })

  it('tells a scope nobody approved from a host without Heimdall', async () => {
    const host = await createRequirementTrackingHost({
      workspace: 'folder',
      contract: {
        objectiveText: '- EXP-1: Write a CSV file.',
        requirements: { version: 1, mode: 'advisory' }
      },
      answer: () => null,
      temporaryDirectories
    })
    cleanups.push(() => host.close())
    const fixtures = { cleanups, temporaryDirectories }
    const reader = await approvedRequirementsReader(
      portOf(host, { worktreeId: MAIN_WORKTREE }),
      fixtures
    )
    expect(await reader.verdicts(host.watcherId)).toMatchObject({
      status: 'awaiting-approval',
      revision: null,
      workspaceRead: 'not_needed',
      requirements: []
    })
    const stopped = await approvedRequirementsReader(
      approvedRequirementsOwner({
        watchers: async () => [],
        objectiveStore: () => {
          throw new Error('Heimdall objective store is unavailable on this runtime')
        },
        resolveTarget: async () => host.target
      }),
      fixtures
    )
    expect(await stopped.verdicts('any')).toEqual({ state: 'unavailable' })
  })
})
