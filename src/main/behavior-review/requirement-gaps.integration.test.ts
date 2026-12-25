import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { provideBehavior } from '../../../plugins/code-intelligence/src/behavior-provider'
import {
  LATER_EDIT,
  UNDO_FILE,
  UNDO_LINES
} from '../../../plugins/code-intelligence/src/fixtures/mapped-workspace'
import { reviewedWorkspace } from '../../../plugins/code-intelligence/src/fixtures/reviewed-workspace'
import { UNDO_WORKSPACE } from '../../../plugins/code-intelligence/src/fixtures/undo-turn-workspace'
import { provideGaps } from '../../../plugins/code-intelligence/src/gaps-provider'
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

const provided = {
  compare_behavior: provideBehavior,
  find_verification_gaps: provideGaps,
  index_pinned_tree: providePinnedIndex
}
const isProvided = (name: string): name is keyof typeof provided => Object.hasOwn(provided, name)

/** A review of two versions by the real analyzer, over what Heimdall answered about a real objective. */
async function reviewed(before: Record<string, string>, after: Record<string, string>) {
  const workspace = await reviewedWorkspace({
    files: before,
    pins: { [BEFORE]: before, [AFTER]: after }
  })
  const { host, directory, open, approval } = workspace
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
  let now = 0
  const reviews = new BehaviorReviews(
    () => analyzer,
    () => now
  )
  const read = (reader = desktop) =>
    reviews.read(
      {
        key: 'pair',
        projectKey: host.projectKey,
        comparison: {
          workspaceId: host.workspaceId,
          versions: { basis: 'pinned-trees', pins: { before: () => BEFORE, after: () => AFTER } },
          paths: [UNDO],
          folder: null
        }
      },
      reader,
      { start: true }
    )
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
