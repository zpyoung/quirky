import type { Context } from '@quirky/plugin-sdk'
import { addedCosts, usageSessionId } from '@quirky/plugin-sdk/agent-usage'
import { DatasetProblem } from '../dataset/case-store'
import type { HostFolders } from '../dataset/evaluation-workspaces'
import type { Spend } from './review-plan'
import type { Reviewer } from './reviewer'

type SessionPorts = Pick<Context, 'sessions' | 'workspaces' | 'agentUsage'>

/** What a comparison needs the host to hold a reviewer to. */
const NEEDED = ['model', 'effort', 'tools', 'writes', 'personal-settings', 'spend'] as const
type Need = (typeof NEEDED)[number]

/**
 * What the published contracts enforce, by name and version. `sessions@1` passes a model and an
 * effort on. It can't limit tools or writes, or leave out the user's own instructions, skills and
 * plugins, and `agentUsage@1` leaves out agents that run in a plugin's own folder. List a contract
 * here only once the host enforces what it adds.
 */
const ENFORCED: Readonly<Record<string, readonly Need[]>> = {
  'sessions@1': ['model', 'effort']
}

/** Why the host can't run a matched reviewer. Any reason refuses the arm: advice is no isolation. */
export function sessionRefusals(contracts: Readonly<Record<string, number>>): Need[] {
  const enforced = new Set(
    Object.entries(contracts).flatMap(([name, version]) => ENFORCED[`${name}@${version}`] ?? [])
  )
  return NEEDED.filter((need) => !enforced.has(need))
}

export function sessionFolders({ workspaces }: SessionPorts, projectKey: string): HostFolders {
  return {
    async create(name) {
      const made = await workspaces.createFolder({ operationId: name, projectKey, name })
      if (made.status === 'refused') {
        throw new DatasetProblem('workspace_refused', made.reason)
      }
      return { path: made.path, hostWorkspaceId: made.workspaceId }
    }
  }
}

const STARTING_MS = 60_000

/** One fresh agent session for each review. The caller holds it to the budget and stops it. */
export function sessionReviewer(
  { sessions, agentUsage }: SessionPorts,
  projectKey: string,
  /** When the report was written, or null without one. */
  reportedAt: (directory: string) => Promise<number | null>,
  now: () => number = Date.now
): Reviewer {
  const spendOf = async (sessionId: string): Promise<Spend> => {
    const { samples, coverage } = await agentUsage.session({
      projectKey,
      sessionId: usageSessionId(projectKey, sessionId)
    })
    const currency = samples[0]?.currency ?? null
    const added = addedCosts(samples).filter((micros) => micros !== null)
    const isKnown =
      coverage === 'complete' &&
      added.length === samples.length &&
      samples.every((sample) => sample.currency === currency)
    return isKnown && currency !== null
      ? { currency, micros: added.reduce((sum, micros) => sum + micros, 0n).toString() }
      : null
  }
  return {
    async start({ operationId, arm, brief, hostWorkspaceId }) {
      if (!hostWorkspaceId) {
        return { refused: 'workspace_refused' }
      }
      const launched = await sessions.launch({
        operationId,
        projectKey,
        workspaceId: hostWorkspaceId,
        agent: arm.agent,
        model: arm.model,
        effort: arm.effort,
        prompt: brief
      })
      if (launched.status === 'refused') {
        return { refused: 'launch_refused' }
      }
      const { sessionId, model, promptDelivered } = launched
      if (model !== arm.model) {
        return { sessionId, problem: 'model_differs' }
      }
      return { sessionId, problem: promptDelivered === false ? 'prompt_not_delivered' : null }
    },
    async poll(sessionId, { directory, startedAt }) {
      const { state } = await sessions.inspect({ projectKey, sessionId })
      const reported = await reportedAt(directory)
      // Nobody may have looked for a while, so the report tells better when the review ended.
      const durationMs = Math.max(0, (reported ?? now()) - startedAt)
      // An agent is idle before it reads its prompt as well as after its report.
      const isStarting = state === 'idle' && reported === null && durationMs < STARTING_MS
      if (state === 'active' || isStarting) {
        return { state: 'running' }
      }
      return state === 'waiting'
        ? { state: 'incomplete', reason: 'asked_for_input', durationMs }
        : { state: 'ended', durationMs }
    },
    async stop(sessionId, operationId) {
      await sessions.stop({ operationId, projectKey, sessionId })
      // The host doesn't report tokens.
      return { spend: await spendOf(sessionId), tokens: null }
    }
  }
}
