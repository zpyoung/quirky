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
import type { PiDurableSessionToolDeps } from './durable-session-tools'
import {
  PI_DURABLE_TRANSPORT,
  piDurableLaunchPart,
  type PiDurableAgentProfile
} from './durable-worker-launch'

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
  context: Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'host'>
): PiDurableSessionToolDeps {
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
        tools: piDurableSessionToolDeps(context),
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
