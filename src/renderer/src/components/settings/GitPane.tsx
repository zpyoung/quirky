import { useEffect, useRef, useState } from 'react'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { SourceControlGroupOrder } from '../../../../shared/ui-chrome-types'
import type { SourceControlAiSettingsPatch } from '../../../../shared/source-control-ai-types'
import { normalizeSourceControlGroupOrder } from '../../../../shared/source-control-group-order'
import {
  REVIEW_REFRESH_FLOORS,
  normalizeReviewRefreshFloor,
  type ReviewRefreshFloorMinutes
} from '../../../../shared/review-refresh-policy'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Switch } from '../ui/switch'
import { AgentSettingChangeDot } from './AgentSettingChangeDot'
import { useAppStore } from '../../store'
import { getGitPaneSearchEntries, gitDiffLegacyEncodingSearchEntry } from './git-search'
import { SearchableSetting } from './SearchableSetting'
import { BranchPrefixFeedback } from './BranchPrefixFeedback'
import { matchesSettingsSearch } from './settings-search'
import { AutoRenameBranchFromWorkSetting } from './AutoRenameBranchFromWorkSetting'
import {
  JIRA_ISSUE_KEY_CASING_KEYWORDS,
  JiraIssueKeyCasingSetting,
  getJiraIssueKeyCasingDescription,
  getJiraIssueKeyCasingTitle
} from './JiraIssueKeyCasingSetting'
import {
  CompareAgainstUpstreamSetting,
  compareAgainstUpstreamMatchesSearch
} from './CompareAgainstUpstreamSetting'
import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'
import {
  KEEP_LOCAL_MAIN_UP_TO_DATE_SECTION_ID,
  getKeepLocalMainUpToDateTitle
} from './keep-local-main-up-to-date-setting'
import { Trans } from 'react-i18next'
import { i18n, translate } from '@/i18n/i18n'
import { SettingsRow, SettingsSegmentedControl } from './SettingsFormControls'
import { HostOwnedSettingsNotice } from './HostOwnedSettingsNotice'
import { useSettingsHostScope } from './settings-host-scope-context'
import { useHostOwnedSettings } from './use-host-owned-settings'
import { GitDiffLegacyEncodingSetting } from './GitDiffLegacyEncodingSetting'

export { getGitPaneSearchEntries }

const KEEP_LOCAL_MAIN_UP_TO_DATE_DESCRIPTION =
  'When you create a workspace, Quirky refreshes the remote base and safely fast-forwards your matching local branch, such as main or master. This keeps commands like git diff main...HEAD from comparing against stale history. Quirky skips the update if that branch has uncommitted changes or local-only commits.'
const KEEP_LOCAL_MAIN_UP_TO_DATE_KEYWORDS = [
  'main',
  'master',
  'origin/main',
  'git diff',
  'behind main',
  'up to date',
  'stale main',
  'refresh local main',
  'base ref',
  'fresh base',
  'safely',
  'worktree'
]
const SOURCE_CONTROL_GROUP_ORDER_KEYWORDS = [
  'group order',
  'changes first',
  'staged first',
  'untracked first',
  'source control',
  'git changes'
]

const reviewRefreshTitle = 'Pull request refresh cadence'
const reviewRefreshDescription =
  'Set the minimum time between automatic review and checks updates. Manual refresh is unchanged.'

function ReviewRefreshCadenceSetting({
  settings,
  updateSettings
}: Pick<GitPaneProps, 'settings' | 'updateSettings'>) {
  return (
    <SearchableSetting title={reviewRefreshTitle} description={reviewRefreshDescription}>
      <SettingsRow
        label={reviewRefreshTitle}
        description={reviewRefreshDescription}
        control={
          <SettingsSegmentedControl<ReviewRefreshFloorMinutes>
            ariaLabel={reviewRefreshTitle}
            value={normalizeReviewRefreshFloor(settings.reviewRefreshFloorMinutes)}
            onChange={(value) => void updateSettings({ reviewRefreshFloorMinutes: value })}
            options={REVIEW_REFRESH_FLOORS.map((value) => ({
              value,
              label: value ? `${value} min` : 'Adaptive'
            }))}
            size="sm"
          />
        }
      />
    </SearchableSetting>
  )
}

export function shouldShowAutoRenameBranchSetting(
  searchQuery: string,
  hasUnsavedBranchPromptChanges: boolean
): boolean {
  return (
    hasUnsavedBranchPromptChanges ||
    matchesSettingsSearch(searchQuery, getAutoRenameBranchSearchEntries())
  )
}

type GitPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  writeSourceControlAiSettings: (patch: SourceControlAiSettingsPatch) => Promise<void>
  displayedGitUsername: string
  hasUnsavedBranchPromptChanges?: boolean
  onBranchPromptDirtyChange?: (dirty: boolean) => void
  branchPromptDiscardSignal?: number
  settingsSearchQuery?: string
}

export function SourceControlGroupOrderSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const value = normalizeSourceControlGroupOrder(settings.sourceControlGroupOrder)
  const title = translate(
    'auto.components.settings.GitPane.sourceControlGroupOrderTitle',
    'Source Control Group Order'
  )
  const description = translate(
    'auto.components.settings.GitPane.sourceControlGroupOrderDescription',
    'Choose whether Staged Changes or Changes appear first in Source Control.'
  )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={SOURCE_CONTROL_GROUP_ORDER_KEYWORDS}
      className="max-w-none"
    >
      <SettingsRow
        label={title}
        description={description}
        alignTop
        control={
          <SettingsSegmentedControl<SourceControlGroupOrder>
            value={value}
            onChange={(nextValue) => {
              if (nextValue !== value) {
                void updateSettings({ sourceControlGroupOrder: nextValue })
              }
            }}
            ariaLabel={title}
            size="sm"
            options={[
              {
                value: 'changes-first',
                label: translate('auto.components.settings.GitPane.changesFirst', 'Changes first')
              },
              {
                value: 'staged-first',
                label: translate('auto.components.settings.GitPane.stagedFirst', 'Staged first')
              }
            ]}
          />
        }
      />
    </SearchableSetting>
  )
}

export function GitPane({
  settings,
  updateSettings,
  writeSourceControlAiSettings,
  displayedGitUsername,
  hasUnsavedBranchPromptChanges = false,
  onBranchPromptDirtyChange,
  branchPromptDiscardSignal,
  settingsSearchQuery
}: GitPaneProps): React.JSX.Element {
  const storeSearchQuery = useAppStore((s) => s.settingsSearchQuery)
  const searchQuery = settingsSearchQuery ?? storeSearchQuery
  const keepLocalMainUpToDateTitle = getKeepLocalMainUpToDateTitle()

  const { scope: hostScope, hostName } = useSettingsHostScope()
  // These two are read by whichever host creates the workspace, so they follow the Settings host picker.
  const host = useHostOwnedSettings({
    target: hostScope.target,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    hostName
  })
  const hostValues = host.settings.state === 'ready' ? host.settings.values : null
  const scopedToServer = hostScope.target.kind === 'environment'
  const branchPrefix = hostValues?.branchPrefix ?? settings.branchPrefix
  const branchPrefixCustom = hostValues?.branchPrefixCustom ?? settings.branchPrefixCustom
  const isBranchPrefixInputMode = branchPrefix !== 'none'
  // Local draft for the editable custom prefix: updateSettings persists through
  // an async IPC round-trip, so a directly-controlled value would only reflect
  // the edit a tick later and React would then re-assign it, snapping the caret
  // to the end. The draft keeps the caret put; the ref guard adopts only genuine
  // external changes (settings reloaded/reset), not the async echo of our own
  // keystrokes, which would clobber fast typing on slow (SSH) round-trips.
  const [customPrefixDraft, setCustomPrefixDraft] = useState(branchPrefixCustom)
  const lastCommittedPrefixRef = useRef(branchPrefixCustom)
  useEffect(() => {
    if (branchPrefixCustom !== lastCommittedPrefixRef.current) {
      lastCommittedPrefixRef.current = branchPrefixCustom
      setCustomPrefixDraft(branchPrefixCustom)
    }
  }, [branchPrefixCustom])
  const branchPrefixInputValue =
    branchPrefix === 'git-username' ? displayedGitUsername : customPrefixDraft

  const visibleSections = [
    matchesSettingsSearch(searchQuery, {
      title: translate('auto.components.settings.GitPane.330f584b50', 'Branch Prefix'),
      description: translate(
        'auto.components.settings.GitPane.1ffaadf0a0',
        'Prefix added to branch names when creating worktrees.'
      ),
      keywords: [
        translate('auto.components.settings.GitPane.cc63fce906', 'branch naming'),
        translate('auto.components.settings.GitPane.2351aa5a31', 'git username'),
        translate('auto.components.settings.GitPane.813e15b346', 'custom')
      ]
    }) ? (
      <SearchableSetting
        key="branch-prefix"
        title={translate('auto.components.settings.GitPane.330f584b50', 'Branch Prefix')}
        description={translate(
          'auto.components.settings.GitPane.1ffaadf0a0',
          'Prefix added to branch names when creating worktrees.'
        )}
        keywords={['branch naming', 'git username', 'custom']}
        className="space-y-3"
      >
        <div className="space-y-0.5">
          <Label>
            {translate('auto.components.settings.GitPane.330f584b50', 'Branch Prefix')}
            {!scopedToServer && (
              <>
                <AgentSettingChangeDot setting="branchPrefix" />
                <AgentSettingChangeDot setting="branchPrefixCustom" />
              </>
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.GitPane.1ec5c91e1d',
              'Choose whether branch names use your Git username, a custom prefix, or no prefix.'
            )}
          </p>
        </div>
        <HostOwnedSettingsNotice state={host.settings.state} hostName={hostName} />
        {hostValues === null ? null : (
          <>
            <div className="flex w-fit gap-1 rounded-md border border-border/50 p-1">
              {(['git-username', 'custom', 'none'] as const).map((option) => (
                <button
                  key={option}
                  onClick={() => void host.update({ branchPrefix: option })}
                  className={`rounded-sm px-3 py-1 text-sm transition-colors ${
                    branchPrefix === option
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {option === 'git-username'
                    ? translate('auto.components.settings.GitPane.a182c5125e', 'Git Username')
                    : option === 'custom'
                      ? translate('auto.components.settings.GitPane.1f32ba27a6', 'Custom')
                      : translate('auto.components.settings.GitPane.3d172725cc', 'None')}
                </button>
              ))}
            </div>
            {scopedToServer && branchPrefix === 'git-username' ? (
              <p className="text-xs text-muted-foreground">
                {translate(
                  'components.settings.hostOwned.gitUsernamePrefix',
                  'Uses the Git username configured on {{host}}.',
                  { host: hostName ?? '' }
                )}
              </p>
            ) : null}
            {isBranchPrefixInputMode && !(scopedToServer && branchPrefix === 'git-username') && (
              <Input
                aria-label={translate(
                  'auto.components.settings.GitPane.330f584b50',
                  'Branch Prefix'
                )}
                value={branchPrefixInputValue}
                onChange={(e) => {
                  const next = e.target.value
                  lastCommittedPrefixRef.current = next
                  setCustomPrefixDraft(next)
                  void host.update({ branchPrefixCustom: next })
                }}
                placeholder={
                  branchPrefix === 'git-username'
                    ? translate(
                        'auto.components.settings.GitPane.aefa1ecb59',
                        'No git username configured'
                      )
                    : translate('auto.components.settings.GitPane.b559bf9899', 'e.g. feature')
                }
                className="max-w-xs"
                readOnly={branchPrefix === 'git-username'}
              />
            )}
            {isBranchPrefixInputMode && !(scopedToServer && branchPrefix === 'git-username') && (
              <BranchPrefixFeedback rawPrefix={branchPrefixInputValue} />
            )}
          </>
        )}
      </SearchableSetting>
    ) : null,
    matchesSettingsSearch(searchQuery, {
      title: getJiraIssueKeyCasingTitle(),
      description: getJiraIssueKeyCasingDescription(),
      keywords: JIRA_ISSUE_KEY_CASING_KEYWORDS
    }) ? (
      <JiraIssueKeyCasingSetting
        key="jira-issue-key-casing"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, {
      title: keepLocalMainUpToDateTitle,
      description: KEEP_LOCAL_MAIN_UP_TO_DATE_DESCRIPTION,
      keywords: KEEP_LOCAL_MAIN_UP_TO_DATE_KEYWORDS
    }) ? (
      <SearchableSetting
        key="refresh-base-ref"
        id={KEEP_LOCAL_MAIN_UP_TO_DATE_SECTION_ID}
        title={keepLocalMainUpToDateTitle}
        description={KEEP_LOCAL_MAIN_UP_TO_DATE_DESCRIPTION}
        keywords={KEEP_LOCAL_MAIN_UP_TO_DATE_KEYWORDS}
        className="flex items-center justify-between gap-4 py-2"
      >
        <div className="space-y-0.5">
          <Label>
            {keepLocalMainUpToDateTitle}
            {!scopedToServer && (
              <AgentSettingChangeDot setting="refreshLocalBaseRefOnWorktreeCreate" />
            )}
          </Label>
          <p className="text-xs text-muted-foreground">
            <Trans
              i18n={i18n}
              defaults={translate(
                'auto.components.settings.GitPane.refreshLocalBaseDescription',
                'When you create a workspace, Quirky refreshes the remote base and safely fast-forwards your matching local branch, such as <mainBranch>main</mainBranch> or <masterBranch>master</masterBranch>. This keeps commands like <diffCommand>git diff main...HEAD</diffCommand> from comparing against stale history. Quirky skips the update if that branch has uncommitted changes or local-only commits.'
              )}
              components={{
                mainBranch: <code />,
                masterBranch: <code />,
                diffCommand: <code />
              }}
            />
          </p>
        </div>
        {hostValues === null ? (
          <HostOwnedSettingsNotice state={host.settings.state} hostName={hostName} />
        ) : (
          <Switch
            aria-label={keepLocalMainUpToDateTitle}
            checked={hostValues.refreshLocalBaseRefOnWorktreeCreate}
            onCheckedChange={(checked) =>
              void host.update({ refreshLocalBaseRefOnWorktreeCreate: checked })
            }
          />
        )}
      </SearchableSetting>
    ) : null,
    matchesSettingsSearch(searchQuery, {
      title: translate(
        'auto.components.settings.GitPane.sourceControlGroupOrderTitle',
        'Source Control Group Order'
      ),
      description: translate(
        'auto.components.settings.GitPane.sourceControlGroupOrderDescription',
        'Choose whether Staged Changes or Changes appear first in Source Control.'
      ),
      keywords: SOURCE_CONTROL_GROUP_ORDER_KEYWORDS
    }) ? (
      <SourceControlGroupOrderSetting
        key="source-control-group-order"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, {
      title: reviewRefreshTitle,
      description: reviewRefreshDescription
    }) ? (
      <ReviewRefreshCadenceSetting
        key="review-refresh-cadence"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    matchesSettingsSearch(searchQuery, gitDiffLegacyEncodingSearchEntry()) ? (
      <GitDiffLegacyEncodingSetting
        key="git-diff-legacy-encoding"
        host={host}
        target={hostScope.target}
        hostName={hostName}
      />
    ) : null,
    compareAgainstUpstreamMatchesSearch(searchQuery) ? (
      <CompareAgainstUpstreamSetting
        key="compare-against-upstream"
        settings={settings}
        updateSettings={updateSettings}
      />
    ) : null,
    shouldShowAutoRenameBranchSetting(searchQuery, hasUnsavedBranchPromptChanges) ? (
      <AutoRenameBranchFromWorkSetting
        key="auto-rename-branch-from-work"
        settings={settings}
        updateSettings={updateSettings}
        writeSourceControlAiSettings={writeSourceControlAiSettings}
        forceVisible={hasUnsavedBranchPromptChanges}
        onBranchPromptDirtyChange={onBranchPromptDirtyChange}
        branchPromptDiscardSignal={branchPromptDiscardSignal}
        settingsSearchQuery={searchQuery}
      />
    ) : null
  ].filter(Boolean)

  return <div className="space-y-4">{visibleSections}</div>
}
