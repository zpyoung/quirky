import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { agentSessionAccountHome } from '../../shared/agent-session-account-home'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { submissionQueuedCardIds } from '../native-chat/agent-session-journal/submission-queued-cards'
import type { DirectoryAccountAgentDefinition } from '../native-chat/agent-session-wire/structured-agent-definition'
import { supportsSupervisedProviderChildLocation } from '../provider-process/supervised-provider-child-location'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/structured-agent-launch-composition'
import { pluginAgentSessionHistory } from '../runtime/structured-agent-roster'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeRegistration
} from '../runtime/structured-agent-runtime-registration-types'
import { agentSessionPinnedLaunchDirectory } from '../runtime/agent-session-record-launch-directory'
import { piDurableModelAccess, PRACTICE_MODEL_ID } from './durable-model-access'
import { PiDurableSessionAdapter } from './durable-session-adapter'
import { observedChatCollection } from '../trace-observation/observed-chat-collection'
import {
  isPiDurableStopSaved,
  PI_DURABLE_HOME_VARIABLE,
  piDurableHome
} from './durable-session-storage'
import { PiDurableWakeSchedule, type PiDurableWakeChat } from './durable-wake-schedule'
import { DelegationLedger } from '../native-chat/delegation/delegation-ledger'
import { PI_DURABLE_MAX_CHILDREN, PiDurableChildLedger } from './durable-child-ledger'
import type { PiDurableSessionToolDeps } from './durable-session-tools'
import {
  PI_DURABLE_TRANSPORT,
  piDurableLaunchPart,
  type PiDurableAgentProfile
} from './durable-worker-launch'

/** The broker subject host-side submissions answer under: this plugin's qualified key. */
const PI_DURABLE_PLUGIN_KEY = 'quirky.pi-durable'

function piDurableAgentDefinition(agent: string): DirectoryAccountAgentDefinition {
  return {
    agent,
    handleTransport: PI_DURABLE_TRANSPORT,
    accountHomeVariable: PI_DURABLE_HOME_VARIABLE,
    capabilities: {
      rewind: false,
      compact: false,
      contextUsage: false,
      imagePrompts: false,
      steering: 'inject',
      approvalEnforcement: 'provider'
    },
    restingOptions: {
      acceptsKey: (key) =>
        (key === 'model' || key === 'effort') &&
        piDurableModelAccess().approvals.isConfigured(agent),
      fallbackModels: () => null,
      effortDefaultsToModel: false
    }
  }
}

/**
 * The host ports for scoped tools, wired from the owning host's own resolvers. The project
 * grant is the host's project-of-workspace identity (`project:<id>` / `folder:<id>`, the keys
 * plugins are granted by); where the host cannot resolve it, the callback returns null and
 * scoped writes fail closed while reads go on.
 */
export function piDurableSessionToolDeps(
  context: Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'host' | 'journalDatabase'>,
  spend?: { childBoundMicros: (sessionId: string) => number | null }
): PiDurableSessionToolDeps {
  const childLedger = new DelegationLedger(
    () => context.journalDatabase,
    () => Date.now()
  )
  const childAdapters = new Map<string, PiDurableChildLedger>()
  const childChains = new Map<string, Promise<void>>()
  const sessionInfoCache = new Map()
  const sessionInfo = (sessionId: string) => {
    let info = sessionInfoCache.get(sessionId)
    if (!info) {
      info = (async () => {
        const record = context.store.getRecord(sessionId)
        if (!record) {
          return null
        }
        const project = await context.deps.resolveWorkspaceProject?.(record.location.workspaceId)
        return project
          ? { projectKey: project.key, workspaceId: record.location.workspaceId }
          : null
      })()
      sessionInfoCache.set(sessionId, info)
    }
    return info
  }
  // One root per parent task: a delivered root never blocks the next run, and the
  // deterministic hashed id rebinds the same root after a host restart with no registry.
  const boundFor = (sessionId: string, rootId: string): number | null => {
    const authorized = spend?.childBoundMicros(sessionId) ?? null
    if (authorized === null) {
      return null
    }
    let committed = 0
    for (const [key, adapter] of childAdapters) {
      if (!key.startsWith(`${sessionId}\n`)) {
        continue
      }
      const view = adapter.view()
      if (view?.rootId === rootId) {
        continue
      }
      committed += (view?.budget?.spentMicros ?? 0) + (view?.budget?.heldMicros ?? 0)
    }
    return Math.floor(Math.max(0, authorized - committed) / PI_DURABLE_MAX_CHILDREN)
  }
  const adapterFor = async (sessionId: string, parentTaskId: string) => {
    const key = `${sessionId}\n${parentTaskId}`
    let adapter = childAdapters.get(key)
    if (!adapter) {
      const info = await sessionInfo(sessionId)
      if (!info) {
        return null
      }
      const rootId = `pd-${createHash('sha256')
        .update(`${sessionId}\n${parentTaskId}`)
        .digest('hex')
        .slice(0, 32)}`
      adapter = new PiDurableChildLedger(
        childLedger,
        { id: rootId, projectKey: info.projectKey },
        { sessionId, hostId: context.deps.hostId },
        info.workspaceId,
        () => boundFor(sessionId, rootId)
      )
      childAdapters.set(key, adapter)
    }
    return adapter
  }
  const childChain = (sessionId: string, work: () => Promise<void>): Promise<void> => {
    const next = (childChains.get(sessionId) ?? Promise.resolve()).then(work)
    childChains.set(
      sessionId,
      next.catch((error: unknown) =>
        context.deps.logger.warn('Pi Durable: a durable child was not recorded', {
          scope: 'pi-durable',
          sessionId,
          error
        })
      )
    )
    return next
  }
  return {
    resolveWorkspacePath: context.deps.resolveWorkspacePath,
    pinnedPath: (sessionId) => {
      const record = context.store.getRecord(sessionId)
      return record ? (agentSessionPinnedLaunchDirectory(record) ?? null) : null
    },
    projectKey: async (workspaceId) =>
      (await context.deps.resolveWorkspaceProject?.(workspaceId))?.key ?? null,
    readCheckPlan: (sessionId) => {
      const plan = context.host()?.checkPlan.of(sessionId)
      return plan
        ? {
            current: () => plan.current(),
            files: () => plan.files(),
            decideCorrection: (run) => plan.decideCorrection(run),
            settleCorrection: (operationId, state) => plan.settleCorrection(operationId, state)
          }
        : null
    },
    correctionsLeft: (sessionId) => {
      const checkPlan = context.host()?.checkPlan
      const spent = checkPlan?.spent(sessionId)
      return checkPlan && spent ? checkPlan.correctionsLeft(spent) : null
    },
    ownerApprovals: context.deps.ownerApprovals
      ? {
          submit: (params) => {
            const broker = context.deps.ownerApprovals?.broker() ?? null
            if (!broker) {
              return Promise.reject(new Error('owner-approvals-unavailable'))
            }
            return broker.submit(
              PI_DURABLE_PLUGIN_KEY,
              params,
              context.deps.ownerApprovals?.attention()
            )
          },
          withdraw: (params) =>
            context.deps.ownerApprovals?.broker()?.withdraw(PI_DURABLE_PLUGIN_KEY, params) ??
            Promise.resolve({ withdrawn: false }),
          changes: (params) =>
            context.deps.ownerApprovals?.broker()?.changes(PI_DURABLE_PLUGIN_KEY, params) ?? {
              items: [],
              cursor: null
            },
          acknowledge: (params) =>
            context.deps.ownerApprovals
              ?.broker()
              ?.acknowledge(PI_DURABLE_PLUGIN_KEY, params.projectKey, params.deliveryIds) ?? 0
        }
      : undefined,
    recordChild: (sessionId, frame) => {
      void childChain(sessionId, async () => {
        const adapter = await adapterFor(sessionId, frame.parent)
        adapter?.record(frame)
      })
    },
    admitChild: async (sessionId, parentTaskId, detached) => {
      await childChain(sessionId, async () => {
        const adapter = await adapterFor(sessionId, parentTaskId)
        if (!adapter) {
          throw new Error('child-session-unknown')
        }
        adapter.admit(parentTaskId, detached)
      })
    },
    cancelChildren: (sessionId) => {
      void childChain(sessionId, async () => {
        for (const [key, adapter] of childAdapters) {
          if (key.startsWith(`${sessionId}\n`)) {
            adapter.cancel()
          }
        }
      })
    },
    deliverChildren: (sessionId) => {
      void childChain(sessionId, async () => {
        for (const [key, adapter] of childAdapters) {
          if (key.startsWith(`${sessionId}\n`)) {
            adapter.deliver()
          }
        }
      })
    }
  }
}

/** The registration of a plugin agent on the `pi-durable` driver, over the profile that answers for
 *  its approval. */
export function piDurableRuntimeRegistration(
  profile: PiDurableAgentProfile
): StructuredAgentRuntimeRegistration {
  const definition = piDurableAgentDefinition(profile.agent)
  return {
    definition,
    transcriptImport: null,
    sessionHistory: pluginAgentSessionHistory('pi-durable', () => []),
    modelCatalog: ({ deps }) => {
      const models = piDurableModelAccess(deps.stateDirectory)
      return models.approvals.isConfigured(profile.agent)
        ? {
            kind: 'probe',
            listingNamesConfiguredModel: true,
            probe: async () => ({ models: models.options(profile.agent), origin: 'probe' })
          }
        : {
            kind: 'unavailable',
            reason: `${profile.displayName} has no models to choose: it calls none.`
          }
    },
    supportsLocation: supportsSupervisedProviderChildLocation,
    resolveAccountHome: async (_request, { stateDirectory }) =>
      agentSessionAccountHome(definition, piDurableHome(stateDirectory)),
    createAdapter: (context) => {
      const models = piDurableModelAccess(context.deps.stateDirectory)
      const chosenModel = (sessionId: string) => {
        const model = context.store.getRecord(sessionId)?.options?.model
        return model && model !== PRACTICE_MODEL_ID ? model : null
      }
      const mayGoOnUnattended = (sessionId: string) => {
        const model = chosenModel(sessionId)
        return model === null || models.allowsUnattended(profile.agent, model)
      }
      return new PiDurableSessionAdapter({
        profile,
        models,
        chosenModel,
        tools: piDurableSessionToolDeps(context, {
          childBoundMicros: (sessionId) => {
            const remaining = models
              .summary(profile.agent, profile.displayName)
              .spending.flatMap((entry) =>
                entry.limitMicros === null
                  ? []
                  : [Math.max(0, entry.limitMicros - entry.usedMicros)]
              )
            if (remaining.length > 0) {
              const least = Math.min(...remaining)
              // Zero authorized remaining never admits a spendable child.
              return least > 0 ? least : chosenModel(sessionId) ? null : 0
            }
            return chosenModel(sessionId) ? null : 0
          }
        }),
        resolveLaunch: composeStructuredLaunch(
          definition,
          structuredAgentLaunchSources(context),
          piDurableLaunchPart(profile)
        ),
        ...(context.deps.readProcessStartTime
          ? { readProcessStartTime: context.deps.readProcessStartTime }
          : {}),
        readConversation: (sessionId) =>
          agentSessionProviderHandleChainHead(
            context.store.getRecord(sessionId)?.providerHandleChain ?? []
          ),
        host: { hostId: context.deps.hostId, profileId: context.deps.claimKeyId },
        readFence: (sessionId) => context.store.getRecord(sessionId)?.lease.runtimeFence ?? 0,
        explain: (sessionId, fence, why) => {
          context
            .host()
            ?.savedWork.say(sessionId, `cannot-go-on:${fence}`, why)
            .catch((error: unknown) =>
              context.deps.logger.warn(`${profile.displayName}: ${why}`, {
                scope: 'pi-durable',
                sessionId,
                error
              })
            )
        },
        mayGoOnUnattended,
        ...(context.deps.goesOnWithSavedWork
          ? {
              createWakeSchedule: ({ isRunning }) =>
                new PiDurableWakeSchedule({
                  isRunning,
                  chats: () => piDurableWakeChats(context, profile.agent),
                  mayGoOnUnattended,
                  savedWork: () => context.host()?.savedWork ?? null,
                  agentName: () => profile.displayName,
                  logger: context.deps.logger
                })
            }
          : {}),
        queuedCards: async (sessionId, clientMessageId) => {
          const journal = await context.host()?.conversationJournal(sessionId)
          const submission = journal?.submission(clientMessageId)
          return journal && submission
            ? submissionQueuedCardIds(journal.queuedMessages, submission)
            : []
        },
        onLifecycle: context.deliverLifecycle,
        ...(context.deps.traceObservation
          ? {
              traces: observedChatCollection({
                service: () => context.deps.traceObservation?.(),
                record: (sessionId) => context.store.getRecord(sessionId) ?? null
              })
            }
          : {}),
        onSettledLate: context.followUps.onDispatchSettledLate,
        logger: context.deps.logger
      })
    }
  }
}

/** The chats whose saved work may go on by itself: ones still open, awake and not stopped. */
function piDurableWakeChats(
  { store }: Pick<StructuredAgentAdapterContext, 'store'>,
  agent: string
): PiDurableWakeChat[] {
  if (store.readOnly) {
    return []
  }
  const tabs = store.getVisibleSessionTabIndex()
  const open = new Set(tabs.sessionIds)
  return store.listRecords().flatMap(({ sessionId, provider, sleptAt, ...record }) => {
    const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
    const isOpen = open.has(sessionId) || !tabs.present
    if (provider !== agent || handle?.transport !== PI_DURABLE_TRANSPORT || !isOpen || sleptAt) {
      return []
    }
    const storage = { directory: dirname(handle.nativeId) }
    return isPiDurableStopSaved(storage) ? [] : [{ sessionId, storage }]
  })
}
