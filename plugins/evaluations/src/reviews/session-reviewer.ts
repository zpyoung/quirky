import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { DatasetProblem } from '../dataset/case-store'
import type { HostFolders } from '../dataset/evaluation-workspaces'
import {
  isSameModel,
  millisecondsOf,
  reportFromReply,
  reviewFromChat,
  spendFromChat
} from './chat-review'
import { hostAnswer } from './host-answer-limit'
import { reviewSpendLimit, type ReviewPlan } from './review-plan'
import type { Reviewer } from './reviewer'
import { REPORT_FILE } from './reviewer-brief'

type SessionPorts = Pick<Context, 'sessions' | 'workspaces' | 'contracts'>

/** What a comparison needs the host to hold a reviewer to, and the contracts that do. */
const HELD_BY = {
  model: ['sessions'],
  effort: ['sessions'],
  tools: ['sessions.chats', 'sessions.readOnly'],
  writes: ['sessions.chats', 'sessions.readOnly'],
  'personal-settings': ['sessions.chats', 'sessions.readOnly'],
  spend: ['sessions.chats', 'sessions.limits']
} as const satisfies Record<string, readonly string[]>

const AGENT = 'claude'
/** The most that a host holds one chat to. */
const MAX_COST_MICROS = 1_000_000_000n
const TOOLS = ['Read', 'Grep', 'Glob']
/** The same for every review, because other agents can read the titles of chats. */
const TITLE = 'Reviewer comparison'

/** Why the host can't run a matched reviewer. Any reason refuses the arm: advice is no isolation. */
export function sessionRefusals(contracts: Readonly<Record<string, number>>): string[] {
  return Object.entries(HELD_BY)
    .filter(([, names]) => names.some((name) => contracts[name] !== 1))
    .map(([need]) => need)
}

/** Refuses what the host would refuse later, or run differently for each reviewer. */
export function assertLivePlan({ arms, budget }: ReviewPlan): void {
  for (const { id, agent, tools } of arms) {
    if (agent !== AGENT) {
      throw new DatasetProblem('live_agent', id)
    }
    if (tools.join() !== TOOLS.join()) {
      throw new DatasetProblem('live_tools', id)
    }
  }
  const { maxSpend, maxReviews } = budget
  const share = maxSpend ? reviewSpendLimit(maxSpend.micros, maxReviews) : 0n
  if (maxSpend?.currency !== 'USD' || share < 1n || share > MAX_COST_MICROS) {
    throw new DatasetProblem('live_budget')
  }
}

/** A contract says what a host can do. This asks whether it will do it for this plugin and agent. */
export async function assertReadOnlyAccess(
  { sessions }: SessionPorts,
  projectKey: string
): Promise<void> {
  const support = await hostAnswer(sessions.accessSupport({ projectKey, agent: AGENT })).catch(
    (error: unknown) => {
      console.error('Could not ask how reviewers are contained', error)
      return null
    }
  )
  const tools = support?.readOnlyTools?.toSorted().join()
  if (!support?.isolated || tools !== TOOLS.toSorted().join()) {
    throw new DatasetProblem('access_not_limited', support?.reason ?? null)
  }
}

export function sessionFolders({ workspaces }: SessionPorts, projectKey: string): HostFolders {
  return {
    async create(name) {
      const made = await hostAnswer(
        workspaces.createFolder({ operationId: name, projectKey, name })
      )
      if (made.status === 'refused') {
        throw new DatasetProblem('workspace_refused', made.reason)
      }
      return { path: made.path, hostWorkspaceId: made.workspaceId }
    }
  }
}

/** When each reply without a time was first seen, so its charge can still arrive. */
const untimedReplies = new Map<string, number>()

function untimedSince(sessionId: string, now: number): number {
  const since = untimedReplies.get(sessionId) ?? now
  untimedReplies.set(sessionId, since)
  return since
}

/** One fresh read-only chat for each review. The caller holds it to the budget and stops it. */
export function sessionReviewer(
  { sessions, contracts }: SessionPorts,
  projectKey: string,
  now: () => number = Date.now
): Reviewer {
  const spendOf = (sessionId: string) =>
    hostAnswer(sessions.readChat({ projectKey, sessionId })).then(spendFromChat, () => null)
  return {
    async start({ operationId, arm, brief, hostWorkspaceId, limits: { activeMs, costMicros } }) {
      if (!hostWorkspaceId) {
        return { refused: 'workspace_refused' }
      }
      if (sessionRefusals(contracts).length > 0) {
        return { refused: 'launch_refused' }
      }
      const started = await hostAnswer(
        sessions.startChat({
          operationId,
          projectKey,
          workspaceId: hostWorkspaceId,
          agent: AGENT,
          model: arm.model,
          effort: arm.effort,
          title: TITLE,
          prompt: brief,
          limits: { activeMs, ...(costMicros !== null && { costMicros }) },
          access: 'read-only'
        })
      ).catch((error: unknown) => {
        console.error('Could not tell whether a reviewer started', error)
        return null
      })
      // The host doesn't say what happened to the review that has this ID.
      const isReused = started?.status === 'refused' && started.code === 'operation_reused'
      if (!started || isReused) {
        return { isUnknown: true }
      }
      if (started.status === 'refused') {
        console.error('Quirky refused to start a reviewer', started.code, started.reason)
        return { refused: 'launch_refused' }
      }
      const { sessionId, startedAt, model, promptDelivered } = started
      const problem = promptDelivered === false ? 'prompt_not_delivered' : null
      return {
        sessionId,
        startedAt: millisecondsOf(startedAt),
        problem: model !== null && !isSameModel(arm.model, model) ? 'model_differs' : problem
      }
    },
    async poll(sessionId, { operationId, arm, directory, isLastLook }) {
      const asked = { operationId, model: arm.model }
      const chat = await hostAnswer(sessions.readChat({ projectKey, sessionId }))
      const at = now()
      const isUntimed =
        chat.found &&
        chat.newestTurn !== null &&
        chat.newestTurn.outcome !== 'running' &&
        chat.newestTurn.finishedAt === null
      const review = reviewFromChat(chat, {
        asked,
        now: at,
        repliedAt: isUntimed ? untimedSince(sessionId, at) : null,
        isLastLook
      })
      if (review.state !== 'ended') {
        return review
      }
      const { durationMs } = review
      const answer = await hostAnswer(sessions.readReply({ projectKey, sessionId }))
      if (!answer.found) {
        return { state: 'incomplete', reason: 'session_lost', durationMs }
      }
      const read = reportFromReply(answer.reply, asked)
      if ('reason' in read) {
        return { state: 'incomplete', reason: read.reason, durationMs }
      }
      if (directory) {
        const path = join(directory, REPORT_FILE)
        // Whatever is there didn't come from this reply.
        await rm(path, { recursive: true, force: true })
        await writeFile(path, read.report, { flag: 'wx' })
      }
      return { state: 'ended', durationMs }
    },
    async stop(sessionId, operationId) {
      untimedReplies.delete(sessionId)
      // Stopping can cut off a charge that is known now.
      const spend = await spendOf(sessionId)
      await hostAnswer(sessions.stop({ operationId: `${operationId}:stop`, projectKey, sessionId }))
      // The host doesn't report tokens.
      return { spend: spend ?? (await spendOf(sessionId)), tokens: null }
    }
  }
}
