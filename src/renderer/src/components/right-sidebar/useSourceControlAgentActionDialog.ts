import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getAgentCatalog } from '@/lib/agent-catalog'
import {
  pickSourceControlLaunchAgent,
  resolveSourceControlLaunchAgentScope
} from '../../../../shared/source-control-launch-agent-selection'
import { useAppStore } from '@/store'
import { useRepoById } from '@/store/selectors'
import type { AgentLaunchOverrides } from '../../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { ensureDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { useSourceControlPickerTarget } from '../source-control/source-control-picker-target'
import { renderSourceControlActionCommandTemplate } from '../../../../shared/source-control-ai-actions'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { SourceControlAgentActionDialogProps } from './SourceControlAgentActionDialog'
import type { UseSourceControlAgentActionDialogResult } from './source-control-agent-action-dialog-result'
import { ensureLocalRuntimeCapabilities } from '@/runtime/local-runtime-capabilities'
import { sourceControlLaunchAppliesAgentArgs } from './source-control-launch-agent-args-applicability'
import { useSavedSourceControlAgentActionAutoStart } from './useSavedSourceControlAgentActionAutoStart'
import {
  buildSourceControlAgentSaveTargets,
  buildSourceControlAgentScopeNote,
  buildSourceControlAgentStatusCopy,
  isSourceControlAgentDetectedAndEnabled
} from './source-control-agent-action-dialog-support'
import { useSourceControlAgentActionStart } from './useSourceControlAgentActionStart'
import {
  useAgentLaunchOptionSelection,
  useSourceControlAgentActionDraftEdits,
  useStableAgentLaunchOptionSelection
} from './fork-automation-launch-settings/useSourceControlAgentActionDraftEdits'

const DEFAULT_SAVE_TARGET_VALUE = 'global'

export function useSourceControlAgentActionDialog({
  open,
  onOpenChange,
  actionId,
  baseCommandInput,
  savedCommandInputTemplate,
  savedAgentArgs,
  savedLaunchOptions,
  worktreeId,
  groupId,
  connectionId,
  repoId,
  promptDelivery = 'submit-after-ready',
  launchPlatform,
  launchSource,
  savedAgentId,
  onSaveAgentDefault,
  onLaunchAccepted,
  onLaunchAborted,
  onLaunched,
  onStart
}: SourceControlAgentActionDialogProps): UseSourceControlAgentActionDialogResult {
  const settings = useAppStore((state) => state.settings)
  const repo = useRepoById(repoId ?? null)
  const target = useSourceControlPickerTarget(worktreeId, repo, connectionId)
  const runtimeEnvironmentId = target?.kind === 'runtime' ? target.environmentId : undefined
  const sshConnectionId = target?.kind === 'ssh' ? target.connectionId : undefined
  const launchAgentScope = useMemo(
    () => resolveSourceControlLaunchAgentScope({ settings, repo, actionId }),
    [actionId, repo, settings]
  )
  // Why: when this repo already overrides the global default, default the save
  // scope to the repo so saving the corrected agent updates that override in
  // place instead of writing a global default the override would still shadow.
  const defaultSaveTargetValue =
    launchAgentScope.overridesGlobalAgent && repoId ? 'repo' : DEFAULT_SAVE_TARGET_VALUE
  const [commandTemplate, setCommandTemplate] = useState(
    savedCommandInputTemplate ?? '{basePrompt}'
  )
  const stableSavedLaunchOptions = useStableAgentLaunchOptionSelection(savedLaunchOptions)
  const [launchOverrides, setLaunchOverrides] = useState<AgentLaunchOverrides>({
    ...savedLaunchOptions,
    ...(savedAgentArgs != null ? { agentArgs: savedAgentArgs } : {})
  })
  const agentArgs = launchOverrides.agentArgs
  const launchOptions = useAgentLaunchOptionSelection(launchOverrides)
  const [selectedAgent, setSelectedAgent] = useState<TuiAgent | null>(savedAgentId ?? null)
  const [detectedAgents, setDetectedAgents] = useState<TuiAgent[]>([])
  const [selectedPiBolt, setSelectedPiBolt] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const openCycleRef = useRef(0)
  const wasOpenRef = useRef(false)
  const [openCycle, setOpenCycle] = useState(0)
  const [detectedOpenCycle, setDetectedOpenCycle] = useState<number | null>(null)
  const saveTargets = useMemo(() => buildSourceControlAgentSaveTargets(repoId), [repoId])
  const [saveLaunchRecipe, setSaveLaunchRecipe] = useState(true)
  const [saveTargetValue, setSaveTargetValue] = useState(defaultSaveTargetValue)

  const disabledAgents = settings?.disabledTuiAgents
  const connectionUnavailable = Boolean(worktreeId && connectionId === undefined)

  const refreshDetectedAgents = useCallback(async (): Promise<TuiAgent[]> => {
    if (connectionUnavailable) {
      setDetectedAgents([])
      setDetecting(false)
      return []
    }
    setDetecting(true)
    try {
      const state = useAppStore.getState()
      // Why: the workspace's own host answers, including a paired server's SSH workspace.
      const nextAgents = await (worktreeId
        ? ensureDetectedAgentsForWorktree(state, worktreeId)
        : runtimeEnvironmentId
          ? state.ensureRuntimeDetectedAgents(runtimeEnvironmentId)
          : sshConnectionId
            ? state.ensureRemoteDetectedAgents(sshConnectionId)
            : state.ensureDetectedAgents())
      setDetectedAgents(nextAgents)
      return nextAgents
    } finally {
      setDetecting(false)
    }
  }, [connectionUnavailable, runtimeEnvironmentId, sshConnectionId, worktreeId])

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    const cycle = wasOpenRef.current ? openCycleRef.current : openCycleRef.current + 1
    if (!wasOpenRef.current) {
      openCycleRef.current = cycle
      setOpenCycle(cycle)
    }
    wasOpenRef.current = true
    setDetectedOpenCycle(null)
    setCommandTemplate(savedCommandInputTemplate ?? '{basePrompt}')
    setLaunchOverrides({
      ...stableSavedLaunchOptions,
      ...(savedAgentArgs != null ? { agentArgs: savedAgentArgs } : {})
    })
    setSelectedAgent(savedAgentId ?? null)
    setSelectedPiBolt(false)
    setSaveLaunchRecipe(true)
    setSaveTargetValue(defaultSaveTargetValue)
    let stale = false
    // Why: whether CLI arguments apply is read synchronously from the local runtime's
    // capabilities; settling them alongside detection keeps the field from appearing for a
    // frame on a launch that turns out to be structured.
    void Promise.all([refreshDetectedAgents(), ensureLocalRuntimeCapabilities()]).then(
      ([nextAgents]) => {
        if (stale || openCycleRef.current !== cycle) {
          return
        }
        setSelectedAgent(
          (current) =>
            current ??
            pickSourceControlLaunchAgent({
              savedAgent: savedAgentId,
              defaultAgent: settings?.defaultTuiAgent,
              detectedAgents: nextAgents,
              disabledAgents
            })
        )
        setDetectedOpenCycle(cycle)
      }
    )
    return () => {
      stale = true
    }
  }, [
    defaultSaveTargetValue,
    disabledAgents,
    open,
    refreshDetectedAgents,
    savedAgentId,
    savedAgentArgs,
    stableSavedLaunchOptions,
    savedCommandInputTemplate,
    repoId,
    settings?.defaultTuiAgent
  ])

  const closeDialog = useCallback(() => onOpenChange(false), [onOpenChange])

  const enabledDetectedAgents = useMemo(
    () => detectedAgents.filter((agent) => isTuiAgentEnabled(agent, disabledAgents)),
    [detectedAgents, disabledAgents]
  )
  const agentOptions = useMemo(
    () =>
      getAgentCatalog().filter(
        (entry) => entry.id === selectedAgent || isTuiAgentEnabled(entry.id, disabledAgents)
      ),
    [disabledAgents, selectedAgent]
  )
  const selectedAgentUnavailable = Boolean(
    !selectedPiBolt &&
    selectedAgent &&
    !isSourceControlAgentDetectedAndEnabled(selectedAgent, detectedAgents, disabledAgents)
  )
  // Why: a Pi-Bolt pick needs no detected terminal agent on this host.
  const hasEnabledAgents = selectedPiBolt || enabledDetectedAgents.length > 0
  const commandInput = renderSourceControlActionCommandTemplate(commandTemplate, {
    basePrompt: baseCommandInput
  })
  const trimmedCommandInput = commandInput.trim()
  // Why: a structured native chat session reads no CLI arguments, so the field is absent on
  // launches that would take that route and present on the terminal launches that apply them.
  // Resolved on every render rather than memoised: it reads the live store and the local
  // runtime's capabilities, neither of which is in a dependency list.
  const agentArgsApply =
    !selectedPiBolt &&
    sourceControlLaunchAppliesAgentArgs({
      agent: selectedAgent,
      worktreeId,
      repoId,
      ...(repo ? { executionHostId: getRepoExecutionHostId(repo) } : {})
    })

  const { deliveryPlan, resetDeliveryPlan, isStarting, handleStart, startWithDetectedAgents } =
    useSourceControlAgentActionStart({
      selectedAgent,
      selectedPiBolt,
      commandInput,
      trimmedCommandInput,
      agentArgs,
      agentArgsApply,
      launchOptions,
      commandTemplate,
      saveLaunchRecipe,
      saveTargetValue,
      actionId,
      repoId,
      settings,
      repo,
      worktreeId,
      groupId,
      promptDelivery,
      launchPlatform,
      // Why: an SSH host runs the plain `quirky` shim; keep the previewed command
      // label aligned with the real remote launch (no `quirky-ide` rename).
      isRemote: typeof connectionId === 'string',
      launchSource,
      connectionUnavailable,
      refreshDetectedAgents,
      onStart,
      onSaveAgentDefault,
      onLaunchAccepted,
      onLaunchAborted,
      onLaunched,
      onClose: closeDialog
    })

  const canStart =
    Boolean(trimmedCommandInput) &&
    Boolean(selectedAgent || selectedPiBolt) &&
    !selectedAgentUnavailable &&
    !connectionUnavailable &&
    !detecting &&
    !isStarting

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        resetDeliveryPlan()
        setSaveLaunchRecipe(true)
        setSaveTargetValue(defaultSaveTargetValue)
      }
      onOpenChange(nextOpen)
    },
    [defaultSaveTargetValue, onOpenChange, resetDeliveryPlan]
  )

  const { autoLaunchPending } = useSavedSourceControlAgentActionAutoStart({
    open,
    openCycle,
    detectionReady: detectedOpenCycle === openCycle,
    actionId,
    baseCommandInput,
    savedAgentId,
    savedCommandInputTemplate,
    savedAgentArgs,
    savedLaunchOptions,
    settings,
    repo,
    repoId,
    worktreeId,
    connectionId,
    selectedAgent,
    selectedPiBolt,
    trimmedCommandInput,
    connectionUnavailable,
    detecting,
    isStarting,
    detectedAgents,
    disabledAgents,
    onAutoStart: ({ detectedAgents: agentsForLaunch, saveTargetValue: matchedTargetValue }) =>
      startWithDetectedAgents({
        detectedAgents: agentsForLaunch,
        saveTargetValueOverride: matchedTargetValue
      })
  })

  const statusCopy = buildSourceControlAgentStatusCopy({
    selectedAgent,
    selectedAgentUnavailable,
    connectionUnavailable,
    hasEnabledAgents,
    detecting
  })

  // Why: editing any launch field invalidates the previewed delivery plan.
  const resetPlanAfter = useCallback(
    <T>(apply: (value: T) => void) =>
      (value: T): void => {
        apply(value)
        resetDeliveryPlan()
      },
    [resetDeliveryPlan]
  )
  const { onSelectedAgentChange, onLaunchOverridesChange } = useSourceControlAgentActionDraftEdits({
    resetDeliveryPlan,
    setSelectedAgent,
    setSelectedPiBolt,
    setLaunchOverrides
  })
  const onCommandTemplateChange = useMemo(
    () => resetPlanAfter(setCommandTemplate),
    [resetPlanAfter]
  )
  const onSaveLaunchRecipeChange = useMemo(
    () => resetPlanAfter(setSaveLaunchRecipe),
    [resetPlanAfter]
  )

  const agentScopeNote = useMemo(
    () => buildSourceControlAgentScopeNote(launchAgentScope),
    [launchAgentScope]
  )

  // Why: opening a chat needs a workspace that already exists; launches that only
  // create one on start (a caller's onStart) keep terminal agents only.
  const allowPiBolt = Boolean(worktreeId)

  return {
    handleOpenChange,
    shouldRenderDialog: !autoLaunchPending,
    agentScopeNote,
    agentOptions,
    selectedAgent,
    selectedPiBolt,
    allowPiBolt,
    target,
    statusCopy,
    agentArgs,
    agentArgsApply,
    launchOptions,
    commandTemplate,
    saveLaunchRecipe,
    saveTargetValue,
    saveTargets,
    settings,
    repo,
    deliveryPlan,
    canStart,
    isStarting,
    onSelectedAgentChange,
    onLaunchOverridesChange,
    onCommandTemplateChange,
    onSaveLaunchRecipeChange,
    onSaveAgentDefaultChange: setSaveTargetValue,
    handleStart
  }
}
