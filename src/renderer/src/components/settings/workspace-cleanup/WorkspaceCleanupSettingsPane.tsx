import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getRuntimeTargetHostId } from '@/runtime/runtime-client-target'
import type { GlobalSettings } from '../../../../../shared/global-settings-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import { errorMessage } from '../../../../../shared/error-message'
import {
  hasEnabledWorkspaceCleanupRule,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupPreviewRow
} from '../../../../../shared/workspace-cleanup-run'
import { Separator } from '../../ui/separator'
import { matchesSettingsSearch } from '../settings-search'
import { SettingsHostScopeUnavailableNotice } from '../SettingsHostScopePicker'
import type { SettingsHostScope } from '../settings-host-scope'
import { useWorkspaceCleanupHostRules } from './use-workspace-cleanup-host-rules'
import { useWorkspaceCleanupHostActivity } from './use-workspace-cleanup-host-activity'
import { WorkspaceCleanupAutomaticSection } from './workspace-cleanup-automatic-section'
import { WorkspaceCleanupManualSection } from './workspace-cleanup-manual-section'
import { WorkspaceCleanupActivitySection } from './workspace-cleanup-activity-section'
import { WorkspaceCleanupProtectionSection } from './workspace-cleanup-protection-section'
import { newRemovals, summarizeMatches } from './workspace-cleanup-preview-matches'
import {
  WorkspaceCleanupRuleRows,
  type WorkspaceCleanupRulePhase
} from './workspace-cleanup-rule-rows'
import {
  setWorkspaceCleanupRuleEnabled,
  type WorkspaceCleanupRuleKey
} from './workspace-cleanup-rule-keys'
import { WorkspaceCleanupChatHistorySetting } from './workspace-cleanup-chat-history-setting'
import {
  WorkspaceCleanupRuleChangeDialog,
  type WorkspaceCleanupRuleChangeRequest
} from './workspace-cleanup-rule-change-dialog'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  useWorkspaceCleanupRuleFocus,
  type WorkspaceCleanupChangeOutcome
} from './use-workspace-cleanup-rule-focus'

type RulesChange = (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules

type ChangeRequest = Omit<WorkspaceCleanupRuleChangeRequest, 'rows'>

type PendingChange = WorkspaceCleanupRuleChangeRequest & { change: RulesChange }

type FailedCheck = { key: WorkspaceCleanupRuleKey; change: RulesChange; request: ChangeRequest }

export function WorkspaceCleanupSettingsPane({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}): React.JSX.Element | null {
  const owner = hostScope.target
  const query = useAppStore((state) => state.settingsSearchQuery)
  const updateWorktreeMeta = useAppStore((state) => state.updateWorktreeMeta)
  const { hostRules, readLatest, reload, update } = useWorkspaceCleanupHostRules(
    owner,
    settings,
    updateSettings
  )
  const rules = hostRules.state === 'ready' ? hostRules.rules : null
  const { hostReport, preview, cleaningUp, cleanUpNow, previewRules, adoptPreview, refreshReport } =
    useWorkspaceCleanupHostActivity(owner, rules)
  const matches = useMemo(() => summarizeMatches(preview), [preview])
  const [pending, setPending] = useState<{
    key: WorkspaceCleanupRuleKey
    phase: WorkspaceCleanupRulePhase
  } | null>(null)
  const [failedCheck, setFailedCheck] = useState<FailedCheck | null>(null)
  const [pendingChange, setPendingChange] = useState<PendingChange | null>(null)
  const [returnTargetKey, setReturnTargetKey] = useState<WorkspaceCleanupRuleKey | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const mountedRef = useMountedRef()
  const { registerSwitch, focusRule, settleFocus } = useWorkspaceCleanupRuleFocus(mountedRef)
  const [unsavedChanges, setUnsavedChanges] = useState(0)
  const search = getWorkspaceCleanupSettingsSearchParts()
  const report = hostReport.state === 'ready' ? hostReport.report : null
  const anyRuleOn = rules
    ? hasEnabledWorkspaceCleanupRule(rules) || Boolean(report?.nextRunAt)
    : false

  if (!hostScope.available) {
    return <SettingsHostScopeUnavailableNotice />
  }
  if (hostRules.state === 'unsupported' || hostReport.state === 'unsupported') {
    return (
      <p className="px-1 text-sm text-muted-foreground">
        {translate(
          'components.settings.workspaceCleanup.unsupportedHost',
          'This host runs a Quirky version without automatic cleanup. Update Quirky on it to use these settings.'
        )}
      </p>
    )
  }
  if (hostRules.state === 'error') {
    return (
      <p className="px-1 text-sm text-muted-foreground">
        {translate(
          'components.settings.workspaceCleanup.rulesLoadFailed',
          "Couldn't load this host's cleanup rules: {{error}}",
          { error: hostRules.message }
        )}{' '}
        <button
          type="button"
          onClick={reload}
          className="underline decoration-muted-foreground/50 underline-offset-4 hover:text-foreground"
        >
          {translate('components.settings.workspaceCleanup.retry', 'Try again')}
        </button>
      </p>
    )
  }
  if (!rules) {
    return null
  }
  const currentRules = rules

  const finishChange = (saved: boolean): void => {
    busyRef.current = false
    setBusy(false)
    setPending(null)
    if (!saved) {
      setUnsavedChanges((count) => count + 1)
    }
  }

  const applyRules = async (
    change: RulesChange,
    request: ChangeRequest | null,
    pendingKey: WorkspaceCleanupRuleKey | null = null
  ): Promise<WorkspaceCleanupChangeOutcome> => {
    if (busyRef.current) {
      return 'busy'
    }
    busyRef.current = true
    setBusy(true)
    setFailedCheck(null)
    const enabling = request?.kind === 'enable' && pendingKey !== null
    setPending(pendingKey ? { key: pendingKey, phase: enabling ? 'checking' : 'saving' } : null)
    const latest = await readLatest()
    if (!mountedRef.current) {
      return 'unmounted'
    }
    if (!latest) {
      finishChange(false)
      return 'host-unavailable'
    }
    const nextRules = change(latest)
    const checked =
      request && hasEnabledWorkspaceCleanupRule(nextRules)
        ? await previewNewRemovals(latest, nextRules, !enabling)
        : { rows: [], nextPreview: null }
    if (!mountedRef.current) {
      return 'unmounted'
    }
    if (!checked) {
      if (enabling && request) {
        setFailedCheck({ key: pendingKey, change, request })
      }
      finishChange(false)
      return 'check-failed'
    }
    if (request && (checked.rows.length > 0 || request.kind === 'disable-ignored-files')) {
      setPending(null)
      setReturnTargetKey(pendingKey)
      setPendingChange({ ...request, rows: checked.rows, change })
      return 'confirming'
    }
    if (enabling) {
      setPending({ key: pendingKey, phase: 'enabling' })
    }
    const saved = await saveRules(nextRules, checked.nextPreview)
    if (!mountedRef.current) {
      return 'unmounted'
    }
    finishChange(saved)
    return saved ? 'saved' : 'save-failed'
  }

  const saveRules = async (
    nextRules: WorkspaceCleanupRules,
    nextPreview: WorkspaceCleanupPreview | null
  ): Promise<boolean> => {
    const saved = await update(nextRules)
    if (saved && nextPreview) {
      adoptPreview(nextRules, nextPreview)
    }
    return saved
  }

  const previewNewRemovals = async (
    latest: WorkspaceCleanupRules,
    nextRules: WorkspaceCleanupRules,
    toastOnFailure = true
  ): Promise<{
    rows: WorkspaceCleanupPreviewRow[]
    nextPreview: WorkspaceCleanupPreview
  } | null> => {
    const previews = await Promise.all([previewRules(nextRules), previewRules(latest)]).catch(
      (error: unknown) => {
        if (toastOnFailure) {
          toast.error(
            translate(
              'components.settings.workspaceCleanup.previewFailed',
              "Couldn't check which workspaces this change matches."
            ),
            { description: errorMessage(error) }
          )
        }
        return null
      }
    )
    return previews
      ? { rows: newRemovals(previews[0], previews[1]), nextPreview: previews[0] }
      : null
  }

  const toggleRule = (key: WorkspaceCleanupRuleKey): void => {
    const enabled = !currentRules[key].enabled
    void applyRules(
      (latest) => setWorkspaceCleanupRuleEnabled(latest, key, enabled),
      enabled ? { kind: 'enable', ruleTitle: search[key].title } : null,
      key
    ).then((outcome) => settleFocus(key, outcome))
  }

  const retryCheck = (): void => {
    if (!failedCheck || busyRef.current) {
      return
    }
    const { key, change, request } = failedCheck
    focusRule(key)
    void applyRules(change, request, key).then((outcome) => settleFocus(key, outcome))
  }

  const returnFocusAfterDialog = (event: Event): void => {
    if (returnTargetKey === null) {
      return
    }
    if (focusRule(returnTargetKey)) {
      event.preventDefault()
    }
    if (pendingChange === null) {
      setReturnTargetKey(null)
    }
  }

  const cancelChange = (): void => {
    setPendingChange(null)
    finishChange(false)
  }

  const confirmChange = async (keep: WorkspaceCleanupPreviewRow[]): Promise<void> => {
    const change = pendingChange
    if (!change) {
      return
    }
    const latest = await readLatest()
    if (!latest || !mountedRef.current) {
      return
    }
    const nextRules = change.change(latest)
    const checked =
      change.kind === 'disable-ignored-files' && !hasEnabledWorkspaceCleanupRule(nextRules)
        ? { rows: [], nextPreview: null }
        : await previewNewRemovals(latest, nextRules)
    if (!checked || !mountedRef.current) {
      return
    }
    const listed = new Set(change.rows.map(workspaceCleanupRowKey))
    if (checked.rows.some((row) => !listed.has(workspaceCleanupRowKey(row)))) {
      setPendingChange({ ...change, rows: checked.rows })
      return
    }
    for (const row of keep) {
      const result = await updateWorktreeMeta(
        row.worktreeId,
        { isPinned: true },
        {
          executionHostId:
            owner.kind === 'environment'
              ? getRuntimeTargetHostId(owner)
              : (row.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
        }
      )
      if (!result.ok) {
        toast.error(
          translate('components.settings.workspaceCleanup.pinFailed', "Couldn't keep {{name}}.", {
            name: row.displayName
          }),
          { description: result.error }
        )
        return
      }
    }
    if (!mountedRef.current) {
      return
    }
    if (await saveRules(nextRules, checked.nextPreview)) {
      setPendingChange(null)
      finishChange(true)
    }
  }

  const showManual = matchesSettingsSearch(query, [search.review])
  const showRuleRows = matchesSettingsSearch(query, [
    search.merged,
    search.unchanged,
    search.inactive,
    search.automationRuns,
    search.orchestrationWorkers
  ])
  const showAutomatic = showRuleRows || matchesSettingsSearch(query, [search.status])
  const showProtection = matchesSettingsSearch(query, [search.keepIgnoredFiles])
  const showActivity = matchesSettingsSearch(query, [search.activity])

  const sections = [
    showManual ? <WorkspaceCleanupManualSection key="manual" /> : null,
    showAutomatic ? (
      <WorkspaceCleanupAutomaticSection
        key="automatic"
        local={owner.kind === 'local'}
        anyRuleOn={anyRuleOn}
        report={report}
        readAt={hostReport.state === 'ready' ? hostReport.readAt : 0}
        cleaningUp={cleaningUp}
        onCleanUpNow={() => void cleanUpNow()}
        showRules={showRuleRows}
      >
        <WorkspaceCleanupRuleRows
          rules={currentRules}
          matches={matches}
          operation={{
            pending,
            failedKey: failedCheck?.key ?? null,
            returnTargetKey,
            busy,
            onRetry: retryCheck,
            switchRef: registerSwitch
          }}
          inactiveDraftKey={unsavedChanges}
          onToggle={toggleRule}
          onChange={(change) =>
            void applyRules(
              change,
              { kind: 'change', ruleTitle: search.inactive.title },
              'inactive'
            )
          }
        />
      </WorkspaceCleanupAutomaticSection>
    ) : null,
    matchesSettingsSearch(query, [search.deleteChatHistory]) ? (
      <WorkspaceCleanupChatHistorySetting
        key="chat-history"
        hostScope={hostScope}
        settings={settings}
        updateSettings={updateSettings}
        onChanged={refreshReport}
      />
    ) : null,
    showProtection ? (
      <WorkspaceCleanupProtectionSection
        key="protection"
        keepIgnoredFiles={currentRules.keepWhen === 'any-local-files'}
        disabled={busy}
        onToggleKeepIgnoredFiles={() => {
          const keepIgnored = currentRules.keepWhen !== 'any-local-files'
          void applyRules(
            (latest) => ({
              ...latest,
              keepWhen: keepIgnored ? 'any-local-files' : 'uncommitted'
            }),
            keepIgnored
              ? null
              : { kind: 'disable-ignored-files', ruleTitle: search.keepIgnoredFiles.title }
          )
        }}
      />
    ) : null,
    showActivity ? <WorkspaceCleanupActivitySection key="activity" hostReport={hostReport} /> : null
  ].filter(Boolean)

  return (
    <div className="space-y-8">
      {sections.map((section, index) => (
        <div key={index} className="space-y-8">
          {index > 0 ? <Separator /> : null}
          {section}
        </div>
      ))}
      <WorkspaceCleanupRuleChangeDialog
        request={pendingChange}
        onCancel={cancelChange}
        onConfirm={confirmChange}
        onCloseAutoFocus={returnFocusAfterDialog}
      />
    </div>
  )
}
