import type { AgentSessionAccountHome } from '../../../shared/agent-session-account-home'
import type { AgentJournalSnapshot } from '../../../shared/agent-session-journal-types'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionDormantSegment } from '../../../shared/agent-session-segment'
import type { AgentSessionModelOption } from '../../../shared/agent-session-wire'
import type {
  AgentSessionSwitchHarnessParams,
  AgentSessionSwitchHarnessResult
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import { assertAgentSessionOptionsAdmitted } from '../../runtime/agent-session-record-options'
import {
  buildPendingHarnessHandoff,
  undeliveredSubmissionKeys
} from './harness-switch-handoff-delivery'
import type { HarnessSwitchHost, HarnessSwitchPorts } from './harness-switch-operation'

type RefusedResult = Extract<AgentSessionSwitchHarnessResult, { status: 'refused' }>
type FallbackReason = 'not-resumable' | 'account-gone' | 'catch-up-too-large'

export type PlannedTarget = {
  resume: AgentSessionDormantSegment | null
  accountHome: AgentSessionAccountHome
  options: Record<string, string> | undefined
  models: readonly AgentSessionModelOption[] | undefined
  fallback: FallbackReason | null
}

/** Where the target goes and what it runs with: the agent's last segment when it can resume and
 *  its catch-up fits, else a new one. */
export async function planTarget(
  host: HarnessSwitchHost,
  ports: HarnessSwitchPorts,
  live: AgentSessionRecord,
  params: Pick<AgentSessionSwitchHarnessParams, 'agent' | 'options'>,
  { items, submissions }: Pick<AgentJournalSnapshot, 'items' | 'submissions'>
): Promise<PlannedTarget | { refusal: RefusedResult }> {
  const remembered = (live.dormantSegments ?? []).findLast(
    (segment) => segment.provider === params.agent
  )
  const models = await savedCatalogModels(host, params.agent)
  let fallback: FallbackReason | null = null
  let resume = remembered ?? null
  if (resume && resume.providerHandleChain.length === 0) {
    fallback = 'not-resumable'
  } else if (resume && !(await ports.accountHomeResolves(resume.accountHome))) {
    fallback = 'account-gone'
  } else if (resume) {
    const catchUp = buildPendingHarnessHandoff({
      items,
      undelivered: undeliveredSubmissionKeys(submissions),
      pending: {
        switchItemId: '',
        kind: 'catch-up',
        sinceItemId: resume.endedAfterItemId,
        untilItemId: null,
        carriedPrompts: [],
        planDraft: null
      },
      agent: params.agent,
      model: params.options?.model ?? resume.options?.model,
      transcriptPath: ''
    })
    fallback = catchUp.trimmed ? 'catch-up-too-large' : null
  }
  if (fallback) {
    resume = null
  }
  let accountHome = resume?.accountHome
  if (!accountHome) {
    try {
      accountHome = await ports.resolveAccountHome(params.agent)
    } catch (error) {
      return {
        refusal: {
          status: 'refused',
          reason: 'agent-unavailable',
          detail: error instanceof Error ? error.message : String(error)
        }
      }
    }
  }
  const defaultModel = models?.find((model) => model.isDefault)
  const options = resume
    ? params.options
    : (params.options ??
      remembered?.options ??
      (defaultModel
        ? {
            model: defaultModel.id,
            ...(defaultModel.defaultEffort ? { effort: defaultModel.defaultEffort } : {})
          }
        : undefined))
  try {
    assertAgentSessionOptionsAdmitted(params.agent, models, options ?? resume?.options)
  } catch (error) {
    return {
      refusal: {
        status: 'refused',
        reason: 'unsupported',
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }
  return { resume, accountHome, options: options ?? resume?.options, models, fallback }
}

export async function savedCatalogModels(
  host: HarnessSwitchHost,
  agent: StructuredAgentId
): Promise<readonly AgentSessionModelOption[] | undefined> {
  const listing = await host.deps.modelCatalog?.read({ agent, savedOnly: true }).catch(() => null)
  return listing && listing.origin !== 'unknown' ? listing.models : undefined
}
