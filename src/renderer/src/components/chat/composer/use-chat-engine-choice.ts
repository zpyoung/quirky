import { useCallback, useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentType } from '../../../../../shared/agent-status-types'
import { resolveNewChatEngine } from '../../../../../shared/chat-provider'
import { isPluginAgentId } from '../../../../../shared/plugins/plugin-agent-id'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { translate } from '@/i18n/i18n'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'
import { switchStructuredDraftEngine } from '@/lib/structured-agent-session-draft-launch'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import { executionHostIdForStructuredTarget } from '@/runtime/structured-agent-session-owner'
import { useHostAgentRoster } from '@/runtime/use-switchable-harnesses'
import { useAppStore } from '@/store'
import type { ComposerEngineChoice, ComposerHarnessChoices } from './composer-types'
import { rememberPickerRoute } from './route-shortcuts-storage'
import { modelChoice } from './picker-route'
import { useHostHarnessCatalog } from './use-host-harness-catalog'

const NO_ENGINES: readonly string[] = []

/**
 * The engine picker of a chat: open to the engines this workspace's host can run until the first
 * message, then the chat's engine shown and fixed. `noEngine` is a draft with nothing to run on. A
 * draft on a plugin's agent keeps it when it can't run, so the chat can say why.
 */
export function useChatEngineChoice(args: {
  sessionId: string
  agent: AgentType
  target: RuntimeClientTarget
  worktreeId: string | undefined
  isVisible: boolean
}): { engineChoice: ComposerEngineChoice; noEngine: boolean; engineUnresolved: boolean } {
  const { sessionId, agent, target, worktreeId, isVisible } = args
  const draft = useStructuredAgentSessionLaunchDraft(sessionId)
  const runnable = useAppStore(
    useShallow((state) =>
      draft && worktreeId ? listRunnableChatEngines(state, worktreeId) : NO_ENGINES
    )
  )
  // An inventory that has not loaded is not "no engine": the tab's own engine stands until it does.
  const inventoryKnown = useAppStore((state) =>
    draft && worktreeId ? readDetectedAgentsForWorktree(state, worktreeId) !== null : true
  )
  const settings = useAppStore((state) => state.settings)
  const hasPlugins =
    useHostAgentRoster(target).registered?.some((row) => isPluginAgentId(row.agent)) === true
  const catalog = useHostHarnessCatalog(target, {
    worktreeId,
    hold: draft && isVisible && hasPlugins
  })
  const executionHostId = executionHostIdForStructuredTarget(target)
  const ownPlugin = isPluginAgentId(agent)
  const listed = draft && inventoryKnown ? runnable : [agent]
  const current = ownPlugin || listed.some((engine) => engine === agent) ? agent : null
  const replacement =
    draft && inventoryKnown && current === null && runnable.length > 0
      ? resolveNewChatEngine({ settings: settings ?? {}, available: runnable }).engine
      : null
  useEffect(() => {
    if (replacement !== null && worktreeId) {
      switchStructuredDraftEngine({ worktreeId, sessionId, engine: replacement })
    }
  }, [replacement, sessionId, worktreeId])
  const { prepare } = catalog
  useEffect(() => {
    if (draft && ownPlugin) {
      prepare(agent)
    }
  }, [agent, draft, ownPlugin, prepare])
  // Plugin agents that can't run stay listed, to say why.
  const blocked = draft
    ? catalog.harnesses.flatMap((entry) =>
        entry.pluginStatus && !listed.includes(entry.agent) ? [entry.agent] : []
      )
    : []
  const shown = [...new Set([...listed, ...blocked, ...(ownPlugin ? [agent] : [])])]
  const { modelsOf, catalogSettled } = catalog
  const choicesFor = useCallback(
    function (choiceAgent: string): ComposerHarnessChoices {
      const models = modelsOf(choiceAgent)
      if (!models && !catalogSettled(choiceAgent)) {
        return { state: 'loading' }
      }
      const listed = models?.map(modelChoice) ?? []
      return {
        state: 'ready',
        choices:
          listed.length !== 0
            ? listed
            : [
                {
                  id: 'default',
                  label: translate('components.chat.composer.harnessDefaultModel', 'Default model'),
                  lastUsed: false
                }
              ]
      }
    },
    [catalogSettled, modelsOf]
  )
  const engineChoice: ComposerEngineChoice = {
    engines: shown.map((id) => {
      const plugin = catalog.pluginAgent(id)
      const label = structuredAgentLabel(id, executionHostId)
      return { id, label, ...(plugin ? { plugin } : {}) }
    }),
    ...(target.kind !== 'local' && shown.some(isPluginAgentId)
      ? {
          heading: translate('components.chat.composer.harnessHeadingHost', 'Engine on {{host}}', {
            host: catalog.hostLabel
          })
        }
      : {}),
    hostId: catalog.hostId,
    prepare,
    choicesFor,
    current,
    locked: !draft,
    onPick(engine, options) {
      if (worktreeId) {
        const picked = switchStructuredDraftEngine({
          worktreeId,
          sessionId,
          engine,
          ...(options ? { options } : {})
        })
        if (picked && options?.model) {
          rememberPickerRoute(catalog.hostId, {
            agent: engine,
            model: options.model,
            ...(options.effort ? { effort: options.effort } : {})
          })
        }
      }
    }
  }
  return {
    engineChoice,
    noEngine: draft && inventoryKnown && runnable.length === 0 && !ownPlugin,
    engineUnresolved: draft && current === null
  }
}
