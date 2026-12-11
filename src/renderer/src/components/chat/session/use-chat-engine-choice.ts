import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { resolveNewChatEngine } from '../../../../../shared/chat-provider'
import type { AgentType } from '../../../../../shared/agent-status-types'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { listRunnableChatEngines } from '@/lib/runnable-chat-engines'
import { switchStructuredDraftEngine } from '@/lib/structured-agent-session-draft-launch'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useStructuredAgentSessionLaunchDraft } from '@/lib/structured-agent-session-launch-registry'
import { useAppStore } from '@/store'
import type { ComposerEngineChoice } from '../composer/composer-types'

const NO_ENGINES: readonly string[] = []

/**
 * The engine picker of a chat: open to the engines this workspace's host can run until the draft
 * is published, then the chat's engine shown and fixed. `noEngine` is a draft with nothing to run on.
 */
export function useChatEngineChoice(args: {
  sessionId: string
  agent: AgentType
  worktreeId: string | undefined
}): {
  draft: boolean
  engineChoice: ComposerEngineChoice
  noEngine: boolean
  engineUnresolved: boolean
} {
  const { sessionId, agent, worktreeId } = args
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
  const listed = draft && inventoryKnown ? runnable : [agent]
  const current = listed.some((engine) => engine === agent) ? agent : null
  const replacement =
    draft && inventoryKnown && current === null && runnable.length > 0
      ? resolveNewChatEngine({ settings: settings ?? {}, available: runnable }).engine
      : null
  useEffect(() => {
    if (replacement !== null && worktreeId) {
      switchStructuredDraftEngine({ worktreeId, sessionId, engine: replacement })
    }
  }, [replacement, sessionId, worktreeId])
  const engineChoice: ComposerEngineChoice = {
    engines: listed.map((id) => ({ id, label: structuredAgentLabel(id) })),
    current,
    locked: !draft,
    onPick: (engine) => {
      if (worktreeId) {
        switchStructuredDraftEngine({ worktreeId, sessionId, engine })
      }
    }
  }
  return {
    draft,
    engineChoice,
    noEngine: draft && inventoryKnown && runnable.length === 0,
    engineUnresolved: draft && current === null
  }
}
