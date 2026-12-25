import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { provideBehavior } from '../../../plugins/code-intelligence/src/behavior-provider'
import { provideDrift } from '../../../plugins/code-intelligence/src/drift/drift-provider'
import {
  ONCE,
  ruledWorkspace
} from '../../../plugins/code-intelligence/src/fixtures/drift-case-workspace'
import {
  DUPLICATED_RUN,
  LOOP_STEPS,
  loopBinding
} from '../../../plugins/code-intelligence/src/fixtures/interrupted-loop'
import {
  LOOP_SESSION,
  LOOP_WORKSPACE
} from '../../../plugins/code-intelligence/src/fixtures/interrupted-loop-workspace'
import {
  LATER_EDIT,
  UNDO_FILE,
  UNDO_LINES
} from '../../../plugins/code-intelligence/src/fixtures/mapped-workspace'
import { reviewedWorkspace } from '../../../plugins/code-intelligence/src/fixtures/reviewed-workspace'
import { UNDO_WORKSPACE } from '../../../plugins/code-intelligence/src/fixtures/undo-turn-workspace'
import { provideGaps } from '../../../plugins/code-intelligence/src/gaps-provider'
import { provideObservations } from '../../../plugins/code-intelligence/src/observation-provider'
import { providePinnedIndex } from '../../../plugins/code-intelligence/src/pinned-index-provider'
import { withRequirementText } from '../../shared/behavior-review/requirement-text'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import { BehaviorReviews, type AnalyzerPort } from './behavior-reviews'

const { path: UNDO } = UNDO_FILE
const CONFLICT = "  if (merged === null) {\n    return 'conflict'\n  }\n"
const WITHOUT_CONFLICT = {
  ...UNDO_WORKSPACE,
  [UNDO]: UNDO_WORKSPACE[UNDO].replace(CONFLICT, '')
}
const BEFORE = 'a'.repeat(64)
const AFTER = 'b'.repeat(64)
/** Longer than any result is kept. */
const LATER_MS = 121_000

const desktop: ProviderReader = { kind: 'desktop', subject: 'desktop' }
const phone: ProviderReader = { kind: 'paired-device', subject: 'phone' }
const question = z.object({ name: z.string(), input: z.unknown() })
const jsonObject = z.record(z.string(), z.json())

type Workspace = Awaited<ReturnType<typeof reviewedWorkspace>>

const provided = {
  compare_behavior: provideBehavior,
  find_behavior_drift: provideDrift,
  find_verification_gaps: provideGaps,
  index_pinned_tree: providePinnedIndex,
  observation_status: (...asked: Parameters<typeof provideDrift>) =>
    provideObservations('observation_status', ...asked)
}
const isProvided = (name: string): name is keyof typeof provided => Object.hasOwn(provided, name)

/** Reads a review of the two pinned versions of a workspace by the real analyzer. */
function reviewsOf(
  workspace: Pick<Workspace, 'host' | 'directory' | 'open'>,
  path: string,
  now: () => number
) {
  const readPair = pairsOf(workspace, path, now)
  return (reader = desktop) => readPair('pair', { before: BEFORE, after: AFTER }, reader)
}

/** The same for any pair of pinned versions, all by one analyzer. */
function pairsOf(
  { host, directory, open }: Pick<Workspace, 'host' | 'directory' | 'open'>,
  path: string,
  now: () => number
) {
  const analyzer: AnalyzerPort = {
    providers: {
      check: async () => {
        if (!host.state.granted) {
          throw new Error('scope_denied')
        }
        return { available: true, revision: 'one' }
      },
      read: async (request, { kind }) => {
        const { name, input } = question.parse(request)
        if (!isProvided(name)) {
          return { available: false, reason: 'incompatible' }
        }
        const answer = await provided[name](host.context(directory, kind), input, open)
        return { available: true, result: jsonObject.parse(answer) }
      }
    }
  }
  const reviews = new BehaviorReviews(() => analyzer, now)
  return (key: string, pins: Record<'before' | 'after', string>, reader = desktop) =>
    reviews.read(
      {
        key,
        projectKey: host.projectKey,
        comparison: {
          workspaceId: host.workspaceId,
          versions: {
            basis: 'pinned-trees',
            pins: { before: () => pins.before, after: () => pins.after }
          },
          paths: [path],
          folder: null
        }
      },
      reader,
      { start: true }
    )
}

/** The same over what Heimdall answered about a real objective. */
async function reviewed(before: Record<string, string>, after: Record<string, string>) {
  const workspace = await reviewedWorkspace({
    files: before,
    pins: { [BEFORE]: before, [AFTER]: after }
  })
  const { approval } = workspace
  let now = 0
  const read = reviewsOf(workspace, UNDO, () => now)
  return {
    ...workspace,
    read,
    /** What a reader learns once the verdicts of this case were read. */
    async told(reviews: typeof approval.state.reviews, reader = desktop) {
      approval.state.reviews = reviews
      now += LATER_MS
      return vi.waitFor(
        async () => {
          const state = await read(reader)
          const requirements = state.state === 'ready' ? state.requirements : undefined
          expect(requirements).toMatchObject({ state: 'ready' })
          return { summary: withRequirementText(state), text: requirements?.text.split('\n') ?? [] }
        },
        { timeout: 20_000 }
      )
    }
  }
}

const CHANGED =
  'R4 (SC-3 “Keep a later edit on other lines”): Linked code changed here (Condition removed in undoFile).'

it('names the scenario whose required branch was removed, and only a current pass verifies it', async () => {
  const { link, told, read, host } = await reviewed(UNDO_WORKSPACE, WITHOUT_CONFLICT)
  await link(UNDO_LINES, LATER_EDIT)

  const { text: edited } = await told('edited')
  expect(edited).toEqual([
    expect.stringContaining('against the workspace as it is now, not these two versions'),
    `${CHANGED} Not verified. An independent review said “Verified”. The files that the review looked at changed.`,
    // A pass of something else stays with what it is about.
    'Other requirements: 0 not met or partly met, 4 not verified.'
  ])
  expect((await told('late')).text[1]).toBe(
    `${CHANGED} Not verified. Files changed while the review ran, so its answer covers no version of them.`
  )
  expect((await told('missing')).text.slice(1)).toEqual([
    `${CHANGED} A review of the current files found it not met.`,
    'Every other approved requirement is verified.'
  ])
  expect((await told('missingRun')).text.slice(1)).toEqual([
    `${CHANGED} Not verified. No independent review has looked at it yet.`,
    'No independent review has run for this objective, so nothing is verified.'
  ])
  expect((await told('unreadable')).text).toEqual([
    'The workspace couldn’t be read, so nobody can say which requirements are verified now.',
    CHANGED
  ])
  expect((await told('restored')).text[1]).toBe(
    `${CHANGED} Verified by a review of the current files.`
  )

  host.state.granted = false
  expect(await read()).toEqual({ state: 'unavailable', reason: 'not-granted' })
}, 60_000)

it('counts a change that no requirement is linked to, next to a full pass', async () => {
  const { told } = await reviewed(UNDO_WORKSPACE, WITHOUT_CONFLICT)
  expect((await told('met')).text).toEqual([
    expect.stringMatching(/^Checked at .*: no linked code changed here, and every approved/),
    '1 change here isn’t linked to any requirement.'
  ])
}, 60_000)

it('does not say what became of linked code that was split', async () => {
  const net = "import { lock, send, store } from 'net-kit'\n"
  const whole = `${net}export function save(user) {\n  lock(user)\n  send(user)\n  store(user)\n  store.flush()\n}`
  const parts = `${net}export function saveRemote(user) {\n  lock(user)\n  send(user)\n}\nexport function saveLocal(user) {\n  store(user)\n  store.flush()\n}`
  const { link, told } = await reviewed({ 'src/a.ts': whole }, { 'src/a.ts': parts })
  await link({ kind: 'range', path: 'src/a.ts', symbol: 'save' }, LATER_EDIT)
  expect((await told('missingRun')).text[1]).toBe(
    'R4 (SC-3 “Keep a later edit on other lines”): Something changed near its linked code, and nobody can say whether it belongs to it. Not verified. No independent review has looked at it yet.'
  )
}, 60_000)

it.each([desktop, phone])(
  'shows a $kind no path of the host',
  async (reader) => {
    const { link, told, approval } = await reviewed(UNDO_WORKSPACE, WITHOUT_CONFLICT)
    approval.approve((text, id) =>
      id === 'R4'
        ? '**SC-3: Keep /Users/ada/notes.txt** **Given** a, **when** you undo, **then** c.'
        : text
    )
    await link(UNDO_LINES, LATER_EDIT)
    const { summary, text } = await told('met', reader)
    expect(text[1]).toContain('R4 (SC-3 “Keep [redacted-path]”): Linked code changed here')
    expect(JSON.stringify(summary)).not.toContain('/Users/')
  },
  60_000
)

it('adds nothing to a review without an objective, also once its indexes made way', async () => {
  const versions = Array.from({ length: 10 }, (_, at) => String(at).repeat(64))
  const workspace = await reviewedWorkspace({
    pins: Object.fromEntries(
      versions.map((pin, at) => [
        pin,
        { ...UNDO_WORKSPACE, 'src/version.ts': `export const version = ${at}\n` }
      ])
    )
  })
  workspace.approval.state.ended = true
  let now = 0
  const readPair = pairsOf(workspace, UNDO, () => now)
  const pairs = Array.from({ length: 5 }, (_, at) => ({
    key: `pair ${at}`,
    pins: { before: versions[2 * at]!, after: versions[2 * at + 1]! }
  }))
  for (const { key, pins } of pairs) {
    await vi.waitFor(
      async () => {
        const state = await readPair(key, pins)
        expect(state.state).toBe('ready')
        expect(state).not.toHaveProperty('requirements')
      },
      { timeout: 20_000 }
    )
  }
  // The analyzer keeps eight of these ten indexes, and the first pair is asked about again.
  now += LATER_MS
  const [first] = pairs
  const told = vi.waitFor(async () =>
    expect(await readPair(first!.key, first!.pins)).toHaveProperty('requirements')
  )
  await expect(told).rejects.toThrow()
}, 60_000)

it('says what a run of the new version shows, until somebody erases that run', async () => {
  const after = { ...LOOP_WORKSPACE, [ONCE.steps]: LOOP_STEPS }
  const before = { ...after, [LOOP_SESSION]: after[LOOP_SESSION].replace("'tidy'", "'clean up'") }
  const workspace = await ruledWorkspace({ pins: { [BEFORE]: before, [AFTER]: after } })
  const { host, record, refresh, tool } = workspace
  await refresh({ tree: 'head' })
  const binding = loopBinding(host.workspaceId, DUPLICATED_RUN.run)
  const approvalId = await record(binding, DUPLICATED_RUN.text)
  const read = reviewsOf(workspace, LOOP_SESSION, () => 0)
  await vi.waitFor(
    async () =>
      expect(await read()).toMatchObject({
        requirements: {
          state: 'ready',
          observed: {
            findings: [{ scenarioId: 'SC-1', run: binding.run, side: 'after', completions: 2 }],
            notCompared: 0
          }
        }
      }),
    { timeout: 20_000 }
  )

  await tool('erase_observations', { approvalId })
  const erased = await read(phone)
  expect(erased).toMatchObject({ requirements: { state: 'ready' } })
  expect(JSON.stringify(erased)).not.toContain(binding.run)
}, 60_000)
