import { readFileSync } from 'node:fs'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { z } from 'zod'
import evaluations from '../../../plugins/evaluations/src/worker'
import { sampleComparison } from '../../../plugins/evaluations/src/seeds/sample-comparison'
import { PLUGIN_V2_CONTRACTS } from '../../../src/shared/plugins/plugin-manifest-fields'

export const PROJECT = 'project:shop'
const FAMILY = 'issue-1012-stale-completion'
const CHAT_CONTRACTS = ['sessions.chats', 'sessions.readOnly', 'sessions.limits']

const { contributes } = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      events: z.array(z.object({ on: z.literal('pullRequest.observed') }))
    })
  })
  .parse(JSON.parse(readFileSync('plugins/evaluations/quirky-plugin.json', 'utf8')))

/** What a host offers, with and without the contracts that hold a reviewer to its plan. */
export const hostContracts = ({ readOnlyChats }: { readOnlyChats: boolean }) => ({
  ...Object.fromEntries(
    [...PLUGIN_V2_CONTRACTS].filter(([name]) => !CHAT_CONTRACTS.includes(name))
  ),
  ...(readOnlyChats && Object.fromEntries(CHAT_CONTRACTS.map((name) => [name, 1])))
})

export type Ask = (command: string, input: unknown) => Promise<unknown>

/** The real worker, as a host starts it. */
export async function startEvaluations({
  kind = 'desktop',
  profile,
  contracts = hostContracts({ readOnlyChats: false }),
  key = async () => null,
  chatHost = {}
}: {
  kind?: string
  profile: string
  contracts?: Record<string, number>
  key?: () => Promise<string | null>
  chatHost?: { sessions?: object; workspaces?: object }
}): Promise<Ask> {
  const invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    contributes.events.map(({ on }) => on)
  )
  const context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: comparisons and an empty run history need only these host capabilities.
    {
      invocation: { kind, subject: 'owner', projectKeys: [PROJECT] },
      contracts,
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT],
          projects: [{ id: 'shop', displayName: 'Shop' }],
          folders: []
        })
      },
      requests: { send: async () => ({ available: false, reason: 'not_enabled' }) },
      secrets: {
        get: async () => ({ value: await key() }),
        set: async () => {
          throw new Error('No secret store')
        }
      },
      ...chatHost
    } as unknown as Context
  return (command, input) => invoke(command, context, input)
}

/** The built-in pair of cases about late results, ready for a search. */
export async function freezeStaleCompletions(ask: Ask): Promise<void> {
  const act = (input: Record<string, unknown>) =>
    ask('datasets.act', { projectKey: PROJECT, ...input })
  await act({ action: 'add-seeds' })
  const { cases } = z
    .object({
      cases: z.array(z.object({ caseKey: z.string(), revision: z.number(), family: z.string() }))
    })
    .parse(await ask('datasets.read', { projectKey: PROJECT, view: 'list' }))
  for (const { caseKey, revision, family } of cases) {
    if (family === FAMILY) {
      await act({ action: 'verify', caseKey, revision })
      await act({ action: 'admitted', caseKey, revision, note: 'Read the whole case.' })
    }
  }
  await act({ action: 'freeze', partitions: { [FAMILY]: 'development' } })
}

/** The sample's two reviewers, asked for real. */
export const livePlan = (changes: Record<string, unknown> = {}) => ({
  ...sampleComparison,
  name: 'Real reviewers',
  arms: sampleComparison.arms.map((arm) => ({
    ...arm,
    agent: 'claude',
    model: 'a-model',
    effort: 'high',
    tools: ['Read', 'Grep', 'Glob']
  })),
  repeats: 1,
  budget: {
    maxReviews: 24,
    minutesPerReview: 10,
    maxSpend: { currency: 'USD', micros: '24000000' }
  },
  runner: { kind: 'sessions' },
  ...changes
})
