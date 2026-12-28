import type { AgentSessionContinuationRequest } from '@/lib/agent-session-continuation'
import {
  INITIAL_HANDOFF_PREVIEW_PHASE,
  type HandoffPreviewPhase
} from '@/lib/fork-session-handoff/handoff-preview-detach'
import { resolveHandoffTarget } from '@/lib/fork-session-handoff/handoff-target-resolution'
import { useAppStore } from '@/store'
import {
  DEFAULT_FORK_SESSION_HANDOFF_INCLUDE_TOGGLES,
  type ForkSessionHandoffIncludeToggles
} from '../../../../../shared/fork-session-handoff/handoff-settings-types'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { PI_BOLT_AGENT_ID } from '../../../../../shared/plugins/pi-bolt-agent-id'
import type { StructuredAgentId } from '../../../../../shared/agent-session-provider-handle'
import { hasSpecificStartDirectory } from '../agent-session-continuation-selection'
import { restoreHandoffDraft, type HandoffDraftSourceIdentity } from './handoff-draft-preservation'

/** The per-open starting values for every field the handoff dialog lets the user change. */
export type HandoffDialogOpenSeed = {
  targetWorktreeId: string
  selectedAgent: StructuredAgentId | null
  includeToggles: ForkSessionHandoffIncludeToggles
  templateId: string | null
  steeringNote: string
  previewPhase: HandoffPreviewPhase
  previewBody: string
}

/**
 * Resolves what a freshly opened handoff dialog should show, preferring a preserved draft over the
 * user's saved preferences and falling back to the source session.
 */
export function buildHandoffDialogOpenSeed({
  draftIdentity,
  anchorWorktreeId,
  request
}: {
  draftIdentity: HandoffDraftSourceIdentity
  anchorWorktreeId: string
  request: AgentSessionContinuationRequest
}): HandoffDialogOpenSeed {
  const restored = restoreHandoffDraft(draftIdentity)
  // Why read through getState: settings.set() returns a freshly deserialized object, so taking
  // preferences as a reactive value would re-seed — and wipe the draft — on any unrelated settings
  // write while the dialog is open.
  const preferences = useAppStore.getState().settings?.forkSessionHandoff
  const detached = restored?.preview.phase === 'detached' ? restored.preview : null

  const seededTargetWorktreeId =
    restored?.targetWorktreeId &&
    resolveHandoffTarget(useAppStore.getState(), restored.targetWorktreeId)
      ? restored.targetWorktreeId
      : anchorWorktreeId
  const seededTarget = resolveHandoffTarget(useAppStore.getState(), seededTargetWorktreeId)
  // Why validate: a draft or saved pick naming neither a built-in agent nor Pi-Bolt is
  // stale; reseeding it would silently launch (or block on) an agent that cannot run.
  const validSeedAgent = (agent: string | null | undefined): StructuredAgentId | null =>
    agent && (isTuiAgent(agent) || agent === PI_BOLT_AGENT_ID) ? agent : null
  const allSettings = useAppStore.getState().settings
  const piBoltDefault =
    allSettings?.defaultAgentOpensChat === true &&
    allSettings?.newChatEngine?.agent === PI_BOLT_AGENT_ID &&
    !hasSpecificStartDirectory(seededTarget?.initialCwd, seededTarget?.workspacePath)
      ? PI_BOLT_AGENT_ID
      : null

  return {
    targetWorktreeId:
      restored?.targetWorktreeId &&
      resolveHandoffTarget(useAppStore.getState(), restored.targetWorktreeId)
        ? restored.targetWorktreeId
        : anchorWorktreeId,
    selectedAgent:
      validSeedAgent(restored?.selectedAgent) ??
      validSeedAgent(preferences?.lastAgent) ??
      piBoltDefault ??
      validSeedAgent(request.source.sourceAgent) ??
      null,
    includeToggles:
      restored?.includeToggles ??
      preferences?.includeToggles ??
      DEFAULT_FORK_SESSION_HANDOFF_INCLUDE_TOGGLES,
    templateId: restored?.templateId ?? preferences?.lastTemplateId ?? null,
    steeringNote: restored?.steeringNote ?? '',
    previewPhase: detached
      ? { phase: 'detached', staleReasons: detached.staleReasons }
      : INITIAL_HANDOFF_PREVIEW_PHASE,
    previewBody: detached ? detached.editedBody : ''
  }
}
