import { toast } from 'sonner'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../shared/automations-types'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import { buildAutomationRrule } from '../../../../shared/automation-schedule-occurrences'
import { isKnownTimeZone } from '../../../../shared/automation-timezone'
import { ensureHooksApproved } from '@/lib/ensure-hooks-confirmed'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { AUTOMATION_CHAT_LAUNCH_CAPABILITY } from '../../../../shared/automation-runtime-capabilities'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getAutomationAuthorityTarget, listAutomationsForTarget } from './automation-host-client'
import {
  dispatchAutomationReread,
  type AutomationDispatchResult
} from './automation-row-action-dispatch'
import { buildDraftPrecheck } from './automation-draft-model'
import { hasExtraAgentArgs } from '../../../../shared/automation-extra-agent-args'
import { buildAutomationRunContextForRepo } from './automation-run-context'
import {
  buildAutomationLaunchOverridesCreateFields,
  buildAutomationLaunchOverridesUpdateFields
} from './fork-automation-launch-settings/automation-launch-overrides-save'
import { resolveAutomationSetupDecisionForSave } from './automation-setup-decision'
import {
  createAutomationOnDestination,
  moveAutomationToDestination,
  resolveAutomationEditDestination,
  saveExistingAutomation
} from './automation-quirky-save-operations'
import type { AutomationSaveContext } from './automation-save-context'

/** Saves an Quirky automation, including destination validation and host moves. */
export async function saveQuirkyAutomation(
  context: AutomationSaveContext,
  time: { hour: number; minute: number; now: number }
): Promise<void> {
  const { store, local, setup, destination, destinationForm, pageRefresh, launchOverridesGate } =
    context
  const { repos, projectHostSetups } = store
  const {
    draft,
    editingAutomationId,
    editingRowKey,
    editingDestination,
    automations,
    setAutomations,
    setDraft,
    selectAutomationId,
    setSelectedRowKey,
    setSelectedAutomationRunPageId,
    setCreateOpen,
    setEditorNotice,
    setEditorNoticeHost,
    moveCreationKeysRef
  } = local
  const {
    automationHostTarget,
    automationDispatchContext,
    invalidateRowHost,
    invalidateWrittenHost,
    rowRecoveryHost,
    createDestination
  } = destination
  const { dialogRepos, editHostResolution, automationDialogTarget } = destinationForm

  // Re-check the destination at the start of the transaction. This keeps all
  // side effects (hook probes and trust prompts) behind the destination fence.
  const createCheck = editingAutomationId === null ? createDestination.check(draft.projectId) : null
  if (createCheck && !createCheck.ok) {
    setEditorNotice(createCheck.notice)
    return
  }

  const rrule =
    draft.preset === 'custom'
      ? draft.customSchedule.trim()
      : buildAutomationRrule({
          preset: draft.preset,
          hour: time.hour,
          minute: time.minute,
          dayOfWeek: Number(draft.dayOfWeek)
        })
  const rawGrace = Number(draft.missedRunGraceMinutes)
  const missedRunGraceMinutes = Number.isFinite(rawGrace) ? Math.max(0, rawGrace) : 720
  const precheck = buildDraftPrecheck(draft)
  const launchOverridesCreateFields = buildAutomationLaunchOverridesCreateFields(
    draft.launchOverrides,
    launchOverridesGate
  )
  const launchOverridesUpdateFields = buildAutomationLaunchOverridesUpdateFields(
    draft.launchOverrides,
    launchOverridesGate
  )
  const reposForDraft = editingAutomationId !== null ? dialogRepos : repos
  const setupResolution =
    editingAutomationId !== null
      ? editHostResolution
      : createCheck
        ? { status: 'ready' as const, ...createCheck.destination }
        : null
  const setupHostId: ExecutionHostId | undefined =
    setupResolution?.status === 'ready' && setupResolution.authority.kind === 'runtime'
      ? (`runtime:${setupResolution.authority.environmentId}` as ExecutionHostId)
      : undefined
  const setupProjectHostSetups = setupHostId
    ? projectHostSetups.filter(
        (candidate) => candidate.repoId !== draft.projectId || candidate.hostId === setupHostId
      )
    : projectHostSetups
  let setupDecision = resolveAutomationSetupDecisionForSave({
    workspaceMode: draft.workspaceMode,
    repoId: draft.projectId,
    repos: reposForDraft,
    projectHostSetups: setupProjectHostSetups,
    yamlHooks:
      draft.workspaceMode === 'new_per_run'
        ? await setup.loadAutomationYamlHooksForRepo(draft.projectId, setupHostId)
        : null,
    draftSetupDecision: draft.setupDecision
  })

  const runContext = buildAutomationRunContextForRepo({
    repoId: draft.projectId,
    repos: reposForDraft,
    projectHostSetups: setupProjectHostSetups
  })
  if (!runContext) {
    toast.error(
      translate(
        'auto.components.automations.AutomationsPage.32534e7c9c',
        'Choose an available workspace before saving.'
      )
    )
    return
  }

  let currentAutomation = editingAutomationId
    ? (automations.find((automation) => automation.id === editingAutomationId) ?? null)
    : null
  if (editingAutomationId !== null) {
    const reread = await dispatchAutomationReread(
      automationDispatchContext,
      { rowKey: editingRowKey ?? '', automationId: editingAutomationId },
      async () =>
        (await listAutomationsForTarget(automationHostTarget ?? { kind: 'local' })).find(
          (automation) => automation.id === editingAutomationId
        ) ?? null
    )
    if (!reread.ok && reread.notice.severity === 'owner') {
      setEditorNotice(reread.notice)
      return
    }
    currentAutomation = (reread.ok ? reread.value : null) ?? currentAutomation
  }

  const destinationResult = resolveAutomationEditDestination({
    currentAutomation,
    editingAutomationId,
    editingDestination,
    draft,
    rowKey: editingRowKey,
    automationDialogTarget,
    editHostEntries: destinationForm.editHostEntries,
    rowRecoveryHost
  })
  if (!destinationResult.ok) {
    setEditorNotice(destinationResult.notice)
    return
  }
  const { editDestination, moveTarget } = destinationResult
  const writeAuthority =
    moveTarget?.authority ?? (createCheck?.ok ? createCheck.destination.authority : undefined)
  const setupOwner = writeAuthority
    ? getAutomationAuthorityTarget(writeAuthority)
    : automationDialogTarget
  let approvedSetupHash: string | undefined
  if (setupDecision === 'run') {
    if (setupOwner.kind === 'local') {
      const approval = await ensureHooksApproved(
        useAppStore.getState,
        draft.projectId,
        'setup',
        undefined,
        undefined,
        undefined,
        { baseRef: draft.baseBranch.trim(), reviewOnly: true, automationSetup: true }
      )
      if (approval.decision === 'skip') {
        setupDecision = 'skip'
      }
      approvedSetupHash = approval.approvedContentHash
    } else if (
      moveTarget ||
      currentAutomation?.setupDecision !== 'run' ||
      !currentAutomation.approvedSetupHash ||
      currentAutomation.projectId !== draft.projectId ||
      currentAutomation.baseBranch !== (draft.baseBranch.trim() || null)
    ) {
      toast.error(
        translate(
          'automations.setupTrust.reviewOnOwner',
          'Review setup on the desktop that owns this automation, or turn off Run setup to save it here.'
        )
      )
      return
    }
  }

  const scheduleChanged = !currentAutomation || currentAutomation.rrule !== rrule
  // An edit that leaves the schedule alone keeps its zone, so a rename elsewhere can't move the hour.
  const timezone =
    currentAutomation && !scheduleChanged && isKnownTimeZone(currentAutomation.timezone)
      ? currentAutomation.timezone
      : Intl.DateTimeFormat().resolvedOptions().timeZone
  const updates: AutomationUpdateInput = {
    name: draft.name,
    prompt: draft.prompt,
    precheck,
    agentId: draft.agentId,
    // Sent only when it carries or clears extras, so other edits stay legacy-shaped.
    ...(hasExtraAgentArgs(draft.extraAgentArgs) || currentAutomation?.extraAgentArgs
      ? { extraAgentArgs: draft.extraAgentArgs }
      : {}),
    ...launchOverridesUpdateFields,
    ...(draft.launchSurface === 'chat' || currentAutomation?.launchSurface === 'chat'
      ? { launchSurface: draft.launchSurface ?? 'terminal' }
      : {}),
    runContext,
    projectId: draft.projectId,
    workspaceMode: draft.workspaceMode,
    workspaceId: draft.workspaceId,
    baseBranch: draft.baseBranch.trim() || null,
    setupDecision,
    ...(setupOwner.kind === 'local' && (approvedSetupHash || currentAutomation?.approvedSetupHash)
      ? { approvedSetupHash: approvedSetupHash ?? null }
      : {}),
    reuseSession:
      draft.launchSurface !== 'chat' && draft.workspaceMode === 'existing' && draft.reuseSession,
    timezone,
    missedRunGraceMinutes
  }
  if (scheduleChanged) {
    updates.rrule = rrule
    updates.dtstart = time.now
  }
  const createInput: AutomationCreateInput = {
    name: draft.name,
    prompt: draft.prompt,
    precheck,
    agentId: draft.agentId,
    ...(hasExtraAgentArgs(draft.extraAgentArgs) ? { extraAgentArgs: draft.extraAgentArgs } : {}),
    ...launchOverridesCreateFields,
    ...(draft.launchSurface === 'chat' ? { launchSurface: 'chat' } : {}),
    runContext,
    projectId: draft.projectId,
    workspaceMode: draft.workspaceMode,
    workspaceId: draft.workspaceId,
    baseBranch: draft.baseBranch.trim() || null,
    setupDecision,
    ...(approvedSetupHash ? { approvedSetupHash } : {}),
    reuseSession:
      draft.launchSurface !== 'chat' && draft.workspaceMode === 'existing' && draft.reuseSession,
    timezone,
    rrule,
    dtstart: updates.dtstart ?? time.now,
    missedRunGraceMinutes
  }

  if (draft.launchSurface === 'chat') {
    const supported =
      setupOwner.kind === 'local' ||
      (await runtimeEnvironmentSupportsCapability(
        setupOwner.environmentId,
        AUTOMATION_CHAT_LAUNCH_CAPABILITY,
        15_000
      ).catch(() => false))
    if (!supported) {
      toast.error(
        translate(
          'components.automations.chatHostUpdate',
          'Update Quirky on this host to save a Chat automation.'
        )
      )
      return
    }
  }

  let saved: AutomationDispatchResult<Automation>
  let originalRemoved = true
  if (moveTarget) {
    const moved = await moveAutomationToDestination(
      {
        automationDispatchContext,
        editingRowKey,
        automationDialogTarget,
        moveCreationKeysRef,
        invalidateWrittenHost
      },
      currentAutomation,
      moveTarget,
      {
        ...createInput,
        dtstart: updates.dtstart ?? currentAutomation?.dtstart ?? createInput.dtstart,
        enabled: currentAutomation?.enabled ?? true,
        sourceContext: currentAutomation?.sourceContext ?? null
      }
    )
    saved = moved.saved
    originalRemoved = moved.originalRemoved
  } else if (editingAutomationId !== null) {
    saved = await saveExistingAutomation(
      context,
      editingAutomationId,
      currentAutomation,
      updates,
      editDestination,
      automationHostTarget,
      editingRowKey
    )
  } else {
    saved = await createAutomationOnDestination(
      createCheck!.destination.authority,
      createInput,
      createCheck!.destination,
      invalidateWrittenHost
    )
  }
  if (!saved.ok) {
    setEditorNotice(saved.notice)
    setEditorNoticeHost(moveTarget?.entry ?? null)
    return
  }
  const automation = saved.value
  if (editingAutomationId !== null) {
    invalidateRowHost(editingRowKey, 'definition')
  } else {
    await pageRefresh.hydratePersistedUIState()
  }
  setAutomations((current) => {
    const next = current.filter((entry) => entry.id !== automation.id)
    return [...next, automation].sort((left, right) => left.name.localeCompare(right.name))
  })
  setDraft((current) => ({ ...current, name: '', prompt: '' }))
  await pageRefresh.refresh()
  if (editingAutomationId !== null && editingRowKey && !moveTarget) {
    setSelectedAutomationRunPageId(null)
    setSelectedRowKey(editingRowKey)
  }
  selectAutomationId(automation.id)
  setCreateOpen(false)
  if (editingAutomationId === null) {
    useAppStore.getState().recordFeatureInteraction('automation-created')
  }
  if (moveTarget && !originalRemoved) {
    return
  }
  toast.success(
    moveTarget
      ? translate(
          'auto.components.automations.AutomationsPage.moved',
          'Automation moved to {host}.'
        ).replace('{host}', () => moveTarget.entry.authorityLabel)
      : editingAutomationId !== null
        ? translate('auto.components.automations.AutomationsPage.244727e655', 'Automation updated.')
        : translate('auto.components.automations.AutomationsPage.2a20596d6b', 'Automation saved.')
  )
}
