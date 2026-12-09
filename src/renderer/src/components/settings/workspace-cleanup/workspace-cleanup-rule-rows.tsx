import { useId, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { formatBytes } from '@/components/status-bar/workspace-space-format'
import {
  WORKSPACE_ARCHIVE_SUPPORTED,
  WORKSPACE_CLEANUP_POLICY_MAX_DAYS,
  WORKSPACE_CLEANUP_POLICY_MIN_DAYS,
  type WorkspaceCleanupInactiveAction,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup-policy'
import type { WorkspaceCleanupPreviewRow } from '../../../../../shared/workspace-cleanup-run'
import { Switch } from '../../ui/switch'
import {
  NumberField,
  SettingsBadge,
  SettingsRow,
  SettingsSegmentedControl
} from '../SettingsFormControls'
import { SearchableSetting } from '../SearchableSetting'
import { matchesSettingsSearch } from '../settings-search'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import {
  WorkspaceCleanupWorkspaceLine,
  workspaceCleanupRowKey
} from './workspace-cleanup-workspace-line'
import type { WorkspaceCleanupRuleKey } from './workspace-cleanup-rule-keys'

export type WorkspaceCleanupRuleMatches = {
  rows: WorkspaceCleanupPreviewRow[]
  sizeBytes: number
}

export type WorkspaceCleanupRulePhase = 'checking' | 'enabling' | 'saving'

export type WorkspaceCleanupRuleOperation = {
  pending: { key: WorkspaceCleanupRuleKey; phase: WorkspaceCleanupRulePhase } | null
  failedKey: WorkspaceCleanupRuleKey | null
  returnTargetKey: WorkspaceCleanupRuleKey | null
  busy: boolean
  onRetry: () => void
  switchRef: (key: WorkspaceCleanupRuleKey, element: HTMLButtonElement | null) => void
}

type RuleRowsProps = {
  rules: WorkspaceCleanupRules
  onToggle: (key: WorkspaceCleanupRuleKey) => void
  onChange: (change: (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules) => void
  matches?: Partial<Record<WorkspaceCleanupRuleKey, WorkspaceCleanupRuleMatches>>
  operation?: WorkspaceCleanupRuleOperation
  inactiveDraftKey?: number
  disabled?: boolean
  forceVisible?: boolean
}

const ADVANCED_RULES: ReadonlySet<WorkspaceCleanupRuleKey> = new Set([
  'automationRuns',
  'orchestrationWorkers'
])

function isAdvancedRule(key: WorkspaceCleanupRuleKey | null): boolean {
  return key !== null && ADVANCED_RULES.has(key)
}

/** The rule switches, shared by the Workspace Cleanup page and a project's custom rules. */
export function WorkspaceCleanupRuleRows({
  rules,
  onToggle,
  onChange,
  matches,
  operation,
  inactiveDraftKey,
  disabled = false,
  forceVisible = false
}: RuleRowsProps): React.JSX.Element {
  const idPrefix = useId()
  const query = useAppStore((state) => state.settingsSearchQuery)
  const search = getWorkspaceCleanupSettingsSearchParts()
  const advancedMatches =
    query.trim() !== '' &&
    matchesSettingsSearch(query, [search.automationRuns, search.orchestrationWorkers])

  const target = operation
    ? (operation.pending?.key ?? operation.failedKey ?? operation.returnTargetKey)
    : null
  const [advancedOpen, setAdvancedOpen] = useState(() => isAdvancedRule(target))
  const [revealedFor, setRevealedFor] = useState(target)
  if (target !== revealedFor) {
    setRevealedFor(target)
    if (isAdvancedRule(target)) {
      setAdvancedOpen(true)
    }
  }
  const advancedExpanded = advancedOpen || advancedMatches
  const Chevron = advancedExpanded ? ChevronDown : ChevronRight

  const ruleRow = (key: WorkspaceCleanupRuleKey, description: string, badge?: string) => {
    const phase = operation?.pending?.key === key ? operation.pending.phase : null
    const failed = operation?.failedKey === key && !rules[key].enabled
    const errorId = `${idPrefix}-${key}-check-failed`
    const shownOn = phase === 'checking' || phase === 'enabling' ? true : rules[key].enabled
    const held = Boolean(operation?.busy) || phase !== null
    return (
      <SearchableSetting {...search[key]} forceVisible={forceVisible}>
        <SettingsRow
          label={
            <span className="leading-snug">
              {search[key].title}
              {badge ? <SettingsBadge className="ml-2 align-middle">{badge}</SettingsBadge> : null}
            </span>
          }
          description={
            <>
              {description}
              {phase === 'checking' ? (
                <span role="status" className="mt-1 flex items-center gap-1.5 text-foreground">
                  <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
                  {translate(
                    'components.settings.workspaceCleanup.rules.checking',
                    'Checking which workspaces match…'
                  )}
                </span>
              ) : failed ? (
                <span id={errorId} role="alert" className="mt-1 block text-destructive">
                  {translate(
                    'components.settings.workspaceCleanup.rules.checkFailed',
                    "Couldn't check which workspaces match."
                  )}{' '}
                  <button
                    type="button"
                    onClick={operation?.onRetry}
                    className="font-medium underline decoration-destructive/50 underline-offset-4 hover:decoration-destructive"
                  >
                    {translate('components.settings.workspaceCleanup.retry', 'Try again')}
                  </button>
                </span>
              ) : matches?.[key] && rules[key].enabled ? (
                <RuleMatchesLine matches={matches[key]} />
              ) : null}
            </>
          }
          control={
            <Switch
              ref={operation ? (element) => operation.switchRef(key, element) : undefined}
              checked={shownOn}
              aria-checked={rules[key].enabled}
              aria-disabled={held ? true : undefined}
              aria-describedby={failed ? errorId : undefined}
              disabled={disabled}
              pending={
                phase === null
                  ? undefined
                  : shownOn && !rules[key].enabled
                    ? 'turning-on'
                    : 'saving'
              }
              onCheckedChange={() => {
                if (!held) {
                  onToggle(key)
                }
              }}
              aria-label={search[key].title}
            />
          }
        />
        {key === 'inactive' && rules.inactive.enabled ? (
          <InactiveRuleOptions
            key={inactiveDraftKey}
            rules={rules}
            onChange={onChange}
            disabled={disabled || Boolean(operation?.busy)}
          />
        ) : null}
      </SearchableSetting>
    )
  }

  return (
    <div className="divide-y divide-border/50">
      {ruleRow(
        'merged',
        search.merged.description,
        translate('components.settings.workspaceCleanup.rules.recommended', 'Recommended')
      )}
      {ruleRow('unchanged', search.unchanged.description)}
      {ruleRow(
        'inactive',
        translate(
          'components.settings.workspaceCleanup.rules.inactiveDescription',
          'No activity for {{count}} days.',
          { count: rules.inactive.afterDays, defaultValue_one: 'No activity for 1 day.' }
        )
      )}
      <div className="py-1.5">
        <button
          type="button"
          aria-expanded={advancedExpanded}
          disabled={advancedMatches}
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="flex w-full items-center gap-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default"
        >
          <Chevron className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span>
              {translate(
                'auto.components.settings.AppearanceAdvancedDisclosure.advanced',
                'Advanced'
              )}
            </span>
            <span className="text-xs font-normal text-muted-foreground">
              {translate(
                'components.settings.workspaceCleanup.rules.advancedDescription',
                'Automation and orchestration worker workspaces'
              )}
            </span>
          </span>
        </button>
        <div
          hidden={!advancedExpanded}
          className={
            operation !== undefined
              ? 'divide-y divide-border/50'
              : 'ml-4 divide-y divide-border/50 border-l border-border pl-4'
          }
        >
          {ruleRow('automationRuns', search.automationRuns.description)}
          {ruleRow('orchestrationWorkers', search.orchestrationWorkers.description)}
        </div>
      </div>
    </div>
  )
}

function InactiveRuleOptions({
  rules,
  onChange,
  disabled
}: {
  rules: WorkspaceCleanupRules
  onChange: RuleRowsProps['onChange']
  disabled: boolean
}): React.JSX.Element {
  const setInactive = (patch: Partial<WorkspaceCleanupRules['inactive']>): void =>
    onChange((latest) => ({ ...latest, inactive: { ...latest.inactive, ...patch } }))
  return (
    <div className="mb-2 ml-4 border-l border-border pl-4">
      <NumberField
        label={translate('components.settings.workspaceCleanup.rules.inactiveFor', 'Inactive for')}
        value={rules.inactive.afterDays}
        min={WORKSPACE_CLEANUP_POLICY_MIN_DAYS}
        max={WORKSPACE_CLEANUP_POLICY_MAX_DAYS}
        integer
        suffix={translate('components.settings.workspaceCleanup.rules.days', 'days')}
        disabled={disabled}
        onChange={(afterDays) => setInactive({ afterDays })}
      />
      {WORKSPACE_ARCHIVE_SUPPORTED ? (
        <SettingsRow
          label={translate('components.settings.workspaceCleanup.rules.then', 'Then')}
          description={
            rules.inactive.action === 'archive'
              ? translate(
                  'components.settings.workspaceCleanup.rules.archiveDescription',
                  'Archive frees disk space and keeps the workspace in the sidebar.'
                )
              : translate(
                  'components.settings.workspaceCleanup.rules.deleteDescription',
                  'Delete removes the workspace and its folder.'
                )
          }
          control={
            <SettingsSegmentedControl<WorkspaceCleanupInactiveAction>
              size="sm"
              value={rules.inactive.action}
              onChange={(action) => setInactive({ action })}
              ariaLabel={translate('components.settings.workspaceCleanup.rules.then', 'Then')}
              options={[
                {
                  value: 'archive',
                  disabled,
                  label: translate('components.settings.workspaceCleanup.rules.archive', 'Archive')
                },
                {
                  value: 'delete',
                  disabled,
                  label: translate('components.settings.workspaceCleanup.rules.delete', 'Delete')
                }
              ]}
            />
          }
        />
      ) : null}
    </div>
  )
}

function RuleMatchesLine({
  matches
}: {
  matches: WorkspaceCleanupRuleMatches
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (matches.rows.length === 0) {
    return null
  }
  return (
    <>
      <span className="mt-1 block tabular-nums">
        {translate(
          'components.settings.workspaceCleanup.rules.matchesCount',
          'Matches {{count}} workspaces now',
          { count: matches.rows.length, defaultValue_one: 'Matches 1 workspace now' }
        )}
        {matches.sizeBytes > 0 ? ` · ${formatBytes(matches.sizeBytes)}` : null}
        {' · '}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="underline decoration-muted-foreground/50 underline-offset-4 hover:text-foreground"
        >
          {open
            ? translate('components.settings.workspaceCleanup.rules.hideMatches', 'Hide')
            : translate('components.settings.workspaceCleanup.rules.showMatches', 'Show')}
        </button>
      </span>
      {open ? (
        <span className="mt-1 block space-y-0.5">
          {matches.rows.map((row) => (
            <WorkspaceCleanupWorkspaceLine
              key={workspaceCleanupRowKey(row)}
              workspace={row}
              trailing={row.sizeBytes !== undefined ? formatBytes(row.sizeBytes) : undefined}
            />
          ))}
        </span>
      ) : null}
    </>
  )
}
