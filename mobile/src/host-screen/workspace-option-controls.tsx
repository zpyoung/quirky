import { useState, type ComponentType } from 'react'
import { Text, View } from 'react-native'
import { TagDot } from '../components/TagDot'
import { MobileSearchField } from '../components/MobileSearchField'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import {
  WORKSPACE_AGENT_ACTIVITY_LAYOUT_CHOICES,
  WORKSPACE_CARD_DISPLAY_CHOICES,
  WORKSPACE_CARD_LAYOUT_CHOICES,
  WORKSPACE_CARD_PROPERTY_CHOICES,
  WORKSPACE_GROUP_BY_CHOICES,
  WORKSPACE_PROJECT_ORDER_CHOICES,
  WORKSPACE_SORT_BY_CHOICES,
  getWorkspaceCardDisplayChoiceLabel,
  getWorkspaceCardPropertiesValue,
  type WorkspaceViewChoice,
  type WorkspaceViewOptionKey
} from '../../../src/shared/workspace-view/workspace-view-options'
import {
  getCheckedHostRows,
  toggleAllVisibleHosts,
  toggleVisibleHostRow
} from '../../../src/shared/workspace-view/workspace-host-visibility'
import type { ExecutionHostId } from '../../../src/shared/execution-host'
import type { WorktreeCardProperty } from '../../../src/shared/ui-chrome-types'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { hostScreenStyles as styles } from './host-screen-styles'
import {
  phoneCardPropertyChoices,
  withoutPhoneHiddenProperties
} from './phone-card-property-choices'
import type { HostScreenController } from './use-host-screen-controller'
import { CheckRow, ChoiceRows, OptionRowList, SwitchRow } from './workspace-option-rows'
import { choiceLabel, summarizeChecklist } from './workspace-option-values'
import {
  PHONE_AUTO_CARD_LAYOUT_NOTE,
  WORKSPACE_TAGS_EDIT_NOTE
} from '../worktree/workspace-options-copy'
import { normalizeTagName } from '../../../src/shared/worktree-tags/worktree-tag-types'

export type WorkspaceOptionHost = { id: ExecutionHostId; label: string }

export type WorkspaceOptionProps = {
  controller: HostScreenController
  hosts: readonly WorkspaceOptionHost[]
  /** The shared option's label. */
  label: string
}

/**
 * How the phone draws one shared option. Inline options draw their own main-sheet row (`framed`
 * ones inside the section's card); the rest show their value on the main sheet and open a page.
 */
export type WorkspaceOptionControl =
  | { kind: 'inline'; framed: boolean; Row: ComponentType<WorkspaceOptionProps> }
  | {
      kind: 'page'
      value: (props: WorkspaceOptionProps) => string
      Page: ComponentType<WorkspaceOptionProps>
    }

/** Detailed and Compact are shared with the desktop; Auto is this phone's alone, so it says so. */
const PHONE_CARD_LAYOUT_CHOICES = WORKSPACE_CARD_LAYOUT_CHOICES.map((choice) =>
  choice.id === 'auto' ? { ...choice, description: PHONE_AUTO_CARD_LAYOUT_NOTE } : choice
)

const CARD_PROPERTY_CHOICES = phoneCardPropertyChoices(WORKSPACE_CARD_PROPERTY_CHOICES)

// Why no Tag grouping: the phone filters by tag but lists no tag sections.
const PHONE_GROUP_BY_CHOICES = WORKSPACE_GROUP_BY_CHOICES.filter((choice) => choice.id !== 'tag')

// Why folder rows: the desktop asks whether it has project groups, which the phone does not read;
// the host lists folder workspaces only under a group, so their rows are that fact as it shows.
function cardDisplayChoices(
  controller: HostScreenController
): WorkspaceViewChoice<WorktreeCardProperty>[] {
  const hasProjectGroups = controller.state.worktrees.some(
    (row) => row.workspaceKind === 'folder-workspace'
  )
  return phoneCardPropertyChoices(WORKSPACE_CARD_DISPLAY_CHOICES).map((choice) => ({
    id: choice.id,
    label: getWorkspaceCardDisplayChoiceLabel(choice, hasProjectGroups)
  }))
}

function hostsValue({ controller, hosts }: WorkspaceOptionProps): string {
  const visible = controller.state.view.filters.visibleHostIds
  const checked = visible ? getCheckedHostRows(hosts, visible) : hosts
  return summarizeChecklist(
    checked.map((host) => host.label),
    hosts.length,
    'All hosts'
  )
}

// As the desktop: while every host shows, no single host is checked, and tapping one shows only it.
function HostsPage({ controller, hosts }: WorkspaceOptionProps) {
  useMobileColorScheme()
  const { settings, state } = controller
  const visible = state.view.filters.visibleHostIds
  const checked = new Set(visible ? getCheckedHostRows(hosts, visible).map((host) => host.id) : [])
  const write = (next: ExecutionHostId[] | null | undefined) => {
    if (next !== undefined) {
      settings.setFilter('visibleHostIds', next)
    }
  }
  return (
    <View style={styles.filterGroup}>
      <OptionRowList>
        {[
          <CheckRow
            key="all"
            label="All hosts"
            checked={!visible}
            onPress={() => write(toggleAllVisibleHosts(hosts, visible))}
          />,
          ...hosts.map((host) => {
            const next = toggleVisibleHostRow(hosts, visible, host)
            return (
              <CheckRow
                key={host.id}
                label={host.label}
                checked={checked.has(host.id)}
                // The last shown host cannot be turned off.
                disabled={next === undefined}
                onPress={() => write(next)}
              />
            )
          })
        ]}
      </OptionRowList>
    </View>
  )
}

function projectsValue({ controller }: WorkspaceOptionProps): string {
  const repos = controller.sectionsResult.uniqueRepos
  const selected = controller.state.view.filters.filterRepoIds
  // As the desktop: no project picked shows every project.
  const checked = selected.length === 0 ? repos : repos.filter((repo) => selected.includes(repo.id))
  return summarizeChecklist(
    checked.map((repo) => repo.name),
    repos.length,
    'All projects'
  )
}

function ProjectsPage({ controller }: WorkspaceOptionProps) {
  useMobileColorScheme()
  const { settings, state } = controller
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const selected = state.view.filters.filterRepoIds
  const repos = controller.sectionsResult.uniqueRepos.filter(
    (repo) => !needle || repo.name.toLowerCase().includes(needle)
  )
  return (
    <View style={styles.filterGroup}>
      <View style={styles.optionSearch}>
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder="Search projects…"
          accessibilityLabel="Search projects"
        />
      </View>
      <OptionRowList>
        {[
          <CheckRow
            key="all"
            label="All projects"
            checked={selected.length === 0}
            onPress={() => settings.setFilter('filterRepoIds', [])}
          />,
          ...repos.map((repo) => (
            <CheckRow
              key={repo.key}
              label={repo.name}
              checked={selected.includes(repo.id)}
              onPress={() => settings.toggleRepoFilter(repo.id)}
              leading={<View style={[styles.filterRepoDot, { backgroundColor: repo.color }]} />}
            />
          ))
        ]}
      </OptionRowList>
    </View>
  )
}

/** The distinct tags on the rows the phone holds, by normalized name, with the first casing seen. */
function tagsSeenOnRows(rows: readonly object[]): { key: string; name: string }[] {
  const seen = new Map<string, string>()
  for (const row of rows) {
    const own = 'tags' in row && Array.isArray(row.tags) ? row.tags : []
    const inherited =
      'inheritedTags' in row && Array.isArray(row.inheritedTags) ? row.inheritedTags : []
    for (const name of [...own, ...inherited]) {
      if (typeof name === 'string' && normalizeTagName(name) && !seen.has(normalizeTagName(name))) {
        seen.set(normalizeTagName(name), name.trim())
      }
    }
  }
  return [...seen]
    .map(([key, name]) => ({ key, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function tagsValue({ controller }: WorkspaceOptionProps): string {
  const selected = controller.state.view.filters.tags ?? []
  const names = tagsSeenOnRows(controller.state.worktrees)
    .filter((tag) => selected.includes(tag.key))
    .map((tag) => tag.name)
  if (names.length === 0) {
    return 'Any'
  }
  return names.length === 1 ? names[0] : `${names.length} tags`
}

function TagsPage({ controller }: WorkspaceOptionProps) {
  const { settings, state } = controller
  const selected = state.view.filters.tags ?? []
  const tags = tagsSeenOnRows(state.worktrees)
  const toggle = (key: string) =>
    settings.setFilter(
      'tags',
      selected.includes(key)
        ? selected.filter((candidate) => candidate !== key)
        : [...selected, key]
    )
  return (
    <View style={styles.filterGroup}>
      <OptionRowList>
        {[
          <CheckRow
            key="any"
            label="Any tag"
            checked={selected.length === 0}
            onPress={() => settings.setFilter('tags', [])}
          />,
          ...tags.map((tag) => (
            <CheckRow
              key={tag.key}
              label={tag.name}
              leading={<TagDot color={controller.tags.colors[tag.key] ?? null} />}
              checked={selected.includes(tag.key)}
              onPress={() => toggle(tag.key)}
            />
          ))
        ]}
      </OptionRowList>
      <Text style={styles.filterSectionLabel}>{WORKSPACE_TAGS_EDIT_NOTE}</Text>
    </View>
  )
}

function choicePage<Id extends string>(
  choices: readonly WorkspaceViewChoice<Id>[],
  selected: (controller: HostScreenController) => Id,
  onSelect: (controller: HostScreenController) => (id: Id) => void,
  error?: (controller: HostScreenController) => string | null
): Extract<WorkspaceOptionControl, { kind: 'page' }> {
  return {
    kind: 'page',
    value: ({ controller }) => choiceLabel(choices, selected(controller)),
    // Picking keeps the page open, as the desktop keeps its submenu open.
    Page: ({ controller }) => {
      const failure = error?.(controller)
      return (
        <>
          {failure ? (
            <Text style={styles.optionError} accessibilityRole="alert">
              {failure}
            </Text>
          ) : null}
          <View style={styles.filterGroup}>
            <ChoiceRows
              choices={choices}
              selected={selected(controller)}
              onSelect={onSelect(controller)}
            />
          </View>
        </>
      )
    }
  }
}

function CardPropertyRows(props: {
  controller: HostScreenController
  choices: readonly WorkspaceViewChoice<WorktreeCardProperty>[]
}) {
  useMobileColorScheme()
  const { settings, state } = props.controller
  return (
    <View style={styles.filterGroup}>
      <OptionRowList>
        {props.choices.map((choice) => (
          <CheckRow
            key={choice.id}
            label={choice.label}
            checked={state.view.worktreeCardProperties.includes(choice.id)}
            onPress={() => settings.toggleCardProperty(choice.id)}
          />
        ))}
      </OptionRowList>
    </View>
  )
}

// As the desktop: "Hover" under Compact, otherwise how many of the phone's properties show.
function showPropertiesValue({ controller }: WorkspaceOptionProps): string {
  const value = getWorkspaceCardPropertiesValue(
    withoutPhoneHiddenProperties(controller.state.view.worktreeCardProperties),
    // Auto expands cards over a shared Compact layout too, so the properties show on them.
    controller.state.view.compactWorktreeCards && !controller.settings.autoCardLayout
  )
  return value === 'hover' ? 'Hover' : value === null ? '' : String(value)
}

function propertiesPage(
  choices: (
    controller: HostScreenController
  ) => readonly WorkspaceViewChoice<WorktreeCardProperty>[],
  options: { value: (props: WorkspaceOptionProps) => string; withAgentLayout: boolean }
): Extract<WorkspaceOptionControl, { kind: 'page' }> {
  const { withAgentLayout } = options
  return {
    kind: 'page',
    value: options.value,
    Page: ({ controller }) => (
      <>
        <CardPropertyRows controller={controller} choices={choices(controller)} />
        {withAgentLayout && (
          <>
            <Text style={styles.filterSectionLabel}>Agent activity layout</Text>
            <MobileSegmentedControl
              segments={WORKSPACE_AGENT_ACTIVITY_LAYOUT_CHOICES.map(({ id, label }) => ({
                value: id,
                label
              }))}
              selected={controller.state.view.agentActivityDisplayMode}
              onSelect={controller.settings.setAgentActivityDisplayMode}
              fill
              style={styles.optionSegmented}
            />
          </>
        )}
      </>
    )
  }
}

function filterSwitch(
  key: Extract<WorkspaceViewOptionKey, `hide${string}` | `always${string}`>
): WorkspaceOptionControl {
  const isExemption = key === 'alwaysShowDefaultBranchWorkspace'
  return {
    kind: 'inline',
    framed: true,
    Row: function FilterSwitch({ controller, label }: WorkspaceOptionProps) {
      const value = controller.state.view.filters[key]
      // The exemption's absence means on (#8873), so only an explicit false reads as off.
      const on = isExemption ? value !== false : value === true
      return (
        <SwitchRow
          label={label}
          value={on}
          indent={isExemption}
          onChange={(next) => controller.settings.setFilter(key, next)}
        />
      )
    }
  }
}

/** One phone control per shared option; a new option fails to compile until it has one. */
export const WORKSPACE_OPTION_CONTROLS: Record<WorkspaceViewOptionKey, WorkspaceOptionControl> = {
  hosts: { kind: 'page', value: hostsValue, Page: HostsPage },
  projects: { kind: 'page', value: projectsValue, Page: ProjectsPage },
  tags: { kind: 'page', value: tagsValue, Page: TagsPage },
  groupBy: {
    kind: 'inline',
    framed: false,
    Row: ({ controller }) => (
      <MobileSegmentedControl
        segments={PHONE_GROUP_BY_CHOICES.map(({ id, label }) => ({ value: id, label }))}
        selected={controller.state.view.groupBy}
        onSelect={controller.settings.handleGroupChange}
        fill
        style={styles.optionSegmented}
      />
    )
  },
  sortBy: choicePage(
    WORKSPACE_SORT_BY_CHOICES,
    (controller) => controller.state.view.sortBy,
    (controller) => controller.settings.handleSortChange
  ),
  projectOrderBy: choicePage(
    WORKSPACE_PROJECT_ORDER_CHOICES,
    (controller) => controller.projectOrderBy,
    (controller) => controller.settings.setProjectOrderBy
  ),
  cardLayout: choicePage(
    PHONE_CARD_LAYOUT_CHOICES,
    (controller) =>
      controller.settings.autoCardLayout
        ? 'auto'
        : controller.state.view.compactWorktreeCards
          ? 'compact'
          : 'detailed',
    (controller) => controller.settings.setCardLayout,
    (controller) => controller.settings.cardLayoutError
  ),
  cardProperties: propertiesPage(() => CARD_PROPERTY_CHOICES, {
    value: showPropertiesValue,
    withAgentLayout: true
  }),
  // As the desktop, Card display shows no value.
  cardDisplay: propertiesPage(cardDisplayChoices, { value: () => '', withAgentLayout: false }),
  hideSleepingWorkspaces: filterSwitch('hideSleepingWorkspaces'),
  alwaysShowDefaultBranchWorkspace: filterSwitch('alwaysShowDefaultBranchWorkspace'),
  hideDefaultBranchWorkspace: filterSwitch('hideDefaultBranchWorkspace'),
  hideAutomationGeneratedWorkspaces: filterSwitch('hideAutomationGeneratedWorkspaces'),
  hideCliCreatedWorkspaces: filterSwitch('hideCliCreatedWorkspaces'),
  hideWorkspacesFromOtherDevices: filterSwitch('hideWorkspacesFromOtherDevices'),
  hideDetachedHeadWorkspaces: filterSwitch('hideDetachedHeadWorkspaces')
}
