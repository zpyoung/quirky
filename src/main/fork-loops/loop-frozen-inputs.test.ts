import { afterEach, expect, it, vi } from 'vitest'
import { asSavedData, type HandoffResourceRef } from '../../packages/plugin-sdk/handoff'
import type { LoopHandoffConfig } from '../../shared/fork-loops/loop-handoff'
import type { PluginService } from '../plugins/plugin-service'
import { sha256Of } from './loop-artifact-store'
import { closeHarnessDatabases, createHarness, FAIL } from './loop-driver.test-support'
import { createLoopFrozenInputs } from './loop-frozen-inputs'

type Read = PluginService['providers']['read']
type Answer = Awaited<ReturnType<Read>>

const SALT = '5'.repeat(64)
const TEXT = 'Keep the limit at 40.\nAsk before raising it.'
const LABEL = 'Limits for the parser'
const COPY: HandoffResourceRef = {
  provider: 'quirky.project-resources',
  id: 'inp_1',
  revision: 'git:head:1',
  digest: sha256Of(`${SALT}\0${TEXT}`),
  required: true
}
const WORKER = { loopId: 'loop-1', worktreeId: 'wt-1', agent: 'claude' } as const

const states = (value: Record<string, string>): Answer => ({
  available: true,
  result: { ok: true, value }
})
const holding = (text: string): Answer =>
  states({
    status: 'ok',
    revision: COPY.revision,
    digest: sha256Of(`${SALT}\0${text}`),
    salt: SALT,
    label: LABEL,
    text
  })

afterEach(() => {
  vi.useRealTimers()
  closeHarnessDatabases()
})

function createCopyHarness(
  resources: HandoffResourceRef[],
  options: { policy?: LoopHandoffConfig['policy']; name?: string } = {}
) {
  const read = vi.fn<Read>(async () => holding(TEXT))
  const harness = createHarness({
    checks: [FAIL, FAIL],
    ...(options.name === undefined ? {} : { loop: { name: options.name } }),
    config: {
      caps: { maxIterations: 2 },
      handoff: { version: 1, policy: options.policy ?? 'clean', resources }
    }
  })
  harness.deps.handoffs.readResource = createLoopFrozenInputs(
    () => ({ providers: { read } }),
    (loopId) => harness.store.getLoop(loopId)?.name
  )
  const manifests = () =>
    harness.deps.handoffs.records.list('loop-1').map(({ manifest }) => manifest)
  return { ...harness, read, manifests }
}

it('gives each new session the approved text and asks again before every send', async () => {
  const h = createCopyHarness([COPY], { name: `${'Nightly '.repeat(40)}\nreview` })
  await h.run()

  expect(h.prompts.map(({ handle }) => handle)).toEqual(['term-0', 'term-1'])
  for (const { prompt } of h.prompts) {
    expect(prompt).toContain(`"${LABEL}"`)
    expect(prompt).toContain(asSavedData(TEXT))
    expect(prompt).not.toContain(SALT)
  }
  const { id, revision, digest, provider } = COPY
  expect(
    h.manifests().map(({ inputs }) => inputs.filter(({ kind }) => kind === 'resource'))
  ).toEqual(
    [1, 2].map(() => [
      {
        id: 'resource-0',
        kind: 'resource',
        group: 'context',
        digest,
        source: { provider, id, revision }
      }
    ])
  )
  // once to choose the session and once right before the prompt, for both iterations
  expect(h.read).toHaveBeenCalledTimes(4)
  const name = 'Nightly '.repeat(40).slice(0, 199)
  for (const call of h.read.mock.calls) {
    expect(call).toEqual([
      {
        pluginKey: provider,
        workspace: 'wt-1',
        name: 'inputs.open',
        version: 1,
        input: { id, revision, digest, use: { kind: 'loop', placeId: 'loop-1', name } }
      },
      { kind: 'desktop', subject: 'loops' }
    ])
  }
})

const denied = async (): Promise<Answer> => {
  throw new Error('scope_denied')
}
it.each<[string, () => Promise<Answer>, string, string]>([
  [
    'withdrawn',
    async () => states({ status: 'withdrawn' }),
    'grant_withdrawn',
    'is no longer allowed'
  ],
  ['expired', async () => states({ status: 'expired' }), 'expired', 'has expired'],
  ['deleted', async () => states({ status: 'deleted' }), 'deleted', 'was deleted'],
  [
    'approved at another revision',
    async () => states({ status: 'mismatch' }),
    'content_changed',
    "doesn't match what was approved"
  ],
  [
    'answered with newer text',
    async () => holding('Raise it to 50. NEWER'),
    'content_changed',
    "doesn't match what was approved"
  ],
  ['missing', async () => states({ status: 'missing' }), 'content_unavailable', "isn't available"],
  ['refused by the host', denied, 'grant_unknown', 'is allowed'],
  [
    'owned by a plugin that is off',
    async () => ({ available: false, reason: 'not_enabled' }),
    'grant_unknown',
    'is allowed'
  ],
  [
    'owned by a plugin that is too old',
    async () => ({ available: false, reason: 'incompatible' }),
    'grant_unknown',
    'is allowed'
  ],
  [
    'refused by its owner',
    async () => ({ available: true, result: { ok: false, code: 'store_newer' } }),
    'grant_unknown',
    'is allowed'
  ]
])(
  'starts nothing with a required copy that is %s, and goes on without an optional one',
  async (_, answer, reason, said) => {
    const required = createCopyHarness([{ ...COPY, id: 'inp_0', required: false }, COPY])
    required.read.mockImplementation(answer)
    await required.run()
    expect(required.prompts).toEqual([])
    expect(required.state.launches).toBe(0)
    expect(required.row()).toMatchObject({ state: 'paused', pauseReason: 'handoff' })
    const { pauseDetail } = required.row()
    expect(pauseDetail).toContain('exact copy 2')
    expect(pauseDetail).toContain(said)
    expect(pauseDetail).not.toMatch(/inp_|Limits/)

    const optional = createCopyHarness([{ ...COPY, required: false }])
    optional.read.mockImplementation(answer)
    await optional.run()
    expect(optional.prompts).toHaveLength(2)
    expect(JSON.stringify(optional.prompts)).not.toMatch(/Saved copy|NEWER/)
    expect(optional.manifests()[1]?.audit.withheld).toContainEqual({ id: 'resource-0', reason })
  }
)

it('stops waiting for an owner that does not answer', async () => {
  vi.useFakeTimers()
  const readResource = createLoopFrozenInputs(
    () => ({ providers: { read: () => new Promise(() => {}) } }),
    () => 'Nightly review'
  )
  const settled = vi.fn()
  void readResource(COPY, WORKER).then(settled)
  await vi.advanceTimersByTimeAsync(4_999)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(settled).toHaveBeenCalledWith(null)
})

it('sends no text that was deleted while a dialog held the prompt back', async () => {
  const h = createCopyHarness([COPY])
  h.runtime.sendTerminalAgentPrompt.mockImplementationOnce(async () => {
    h.read.mockResolvedValue(states({ status: 'deleted' }))
    throw new Error('agent_prompt_blocked')
  })
  await h.run()

  expect(h.runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
  expect(h.prompts).toEqual([])
  expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'handoff' })
  expect(h.row().pauseDetail).toContain('exact copy 1 was deleted')
  expect(h.store.listIterations('loop-1')[0]?.promptSent).toBe('')
})

it('keeps what an earlier iteration was given on record after the copy is gone', async () => {
  const h = createCopyHarness([COPY])
  let given = ''
  h.steps.push(({ sentAt }) => {
    given = JSON.stringify(h.manifests())
    h.read.mockResolvedValue(states({ status: 'deleted' }))
    return { kind: 'settled', settledAt: sentAt }
  })
  await h.run()

  expect(h.prompts).toHaveLength(1)
  expect(h.row().pauseDetail).toContain('exact copy 1 was deleted')
  expect(given).toContain(COPY.digest)
  expect(JSON.stringify(h.manifests())).toBe(given)
  expect(h.store.listIterations('loop-1')[0]?.promptSent).toContain(asSavedData(TEXT))
})

it('asks nothing for a loop without copies, or for a copy it has no owner for', async () => {
  const none = createCopyHarness([])
  await none.run()
  expect(none.prompts).toHaveLength(2)
  expect(none.read).not.toHaveBeenCalled()

  const other = createCopyHarness([{ ...COPY, provider: 'example.resources' }])
  await other.run()
  expect(other.read).not.toHaveBeenCalled()
  expect(other.prompts).toEqual([])
  expect(other.row().pauseDetail).toContain("Quirky couldn't confirm that exact copy 1 is allowed")
})
