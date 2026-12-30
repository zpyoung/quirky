import { buildAutomationHostCatalog } from '@/components/automations/automation-host-catalog'
import { automationHostLoadCounts } from '@/components/automations/automation-host-cache-health'
import type { AutomationHostCatalogView } from '@/components/automations/use-automation-host-catalog'
import type { AutomationListRow } from '@/components/automations/automation-list-row-identity'
import {
  makeAutomation,
  makeAutomationListRow,
  makeRun,
  makeRunUsage,
  makeStoreState,
  REPO_ID
} from '@/components/automations/automations-page-fixtures'
import type { AutomationDraft } from '@/components/automations/AutomationEditorDialog'
import type { AutomationTemplate } from '@/components/automations/automation-templates'
import { buildDraftPrecheck, parseDraftTime } from '@/components/automations/automation-draft-model'
import {
  buildAutomationCronSchedule,
  nextAutomationOccurrenceAfter
} from '../../../src/shared/automation-schedule-occurrences'
import type { Automation } from '../../../src/shared/automations-types'

export const NOW = Date.UTC(2026, 11, 15, 15)
export const HOUR = 60 * 60 * 1000
export const noop = (): void => undefined
export const setupCommand = 'printf "Prepare workspace\\n"'

export function automationProjects() {
  const { repoMap, worktreeMap } = makeStoreState()
  return {
    repoMap,
    worktreeMap,
    repos: [...repoMap.values()],
    worktrees: [...worktreeMap.values()]
  }
}

export function storyAutomation() {
  return makeAutomation({
    name: 'Nightly repo audit',
    prompt: 'Review dependency updates and summarize new risks.',
    rrule: '0 9 * * 1-5',
    dtstart: NOW - HOUR * 24,
    nextRunAt: NOW + HOUR * 18,
    precheck: { command: 'test -f package.json', timeoutSeconds: 60 }
  })
}

export function automationRows() {
  return [
    makeAutomationListRow({ automation: storyAutomation() }),
    makeAutomationListRow({
      automation: makeAutomation({
        id: 'a-release',
        name: 'Prepare release notes',
        enabled: false,
        nextRunAt: 0
      })
    })
  ]
}

export function automationRuns() {
  return [
    makeRun({
      id: 'run-audit-complete',
      title: 'Dependency audit',
      scheduledFor: NOW - HOUR,
      startedAt: NOW - HOUR,
      dispatchedAt: NOW - HOUR,
      createdAt: NOW - HOUR,
      usage: makeRunUsage({ collectedAt: NOW - HOUR }),
      outputSnapshot: {
        format: 'plain_text',
        content: 'Dependency audit finished. No new risks found.',
        capturedAt: NOW - HOUR,
        truncated: false
      }
    }),
    makeRun({
      id: 'run-audit-failed',
      title: 'Previous dependency audit',
      scheduledFor: NOW - 3 * HOUR,
      startedAt: NOW - 3 * HOUR,
      dispatchedAt: null,
      createdAt: NOW - 3 * HOUR,
      status: 'dispatch_failed',
      error: 'The agent executable could not be found.'
    })
  ]
}

export function automationHostCatalog(
  rows: readonly AutomationListRow[]
): AutomationHostCatalogView {
  const catalog = buildAutomationHostCatalog({
    desktop: {
      label: 'This computer',
      ssh: {
        targetsHydrated: true,
        targets: [],
        removedTargetLabels: new Map(),
        connectionStatusByTargetId: new Map()
      }
    },
    runtimes: [],
    runtimeCatalogSettled: true,
    referencedStableKeys: []
  })
  return {
    catalog,
    entries: catalog.entries,
    resolution: { status: 'all', effective: { kind: 'all' }, entry: null, announceFallback: false },
    rows: {
      rows,
      automations: rows.map((row) => row.automation),
      capturedOwners: new Map(),
      groups: [],
      answered: true
    },
    loadCounts: automationHostLoadCounts(catalog),
    selectHost: noop,
    recover: noop,
    refreshHosts: noop,
    notifyAuthorityChange: noop
  }
}

export function makeDraft(overrides: Partial<AutomationDraft> = {}): AutomationDraft {
  return {
    name: '',
    prompt: '',
    agentId: 'claude',
    extraAgentArgs: '',
    launchOverrides: {},
    projectId: REPO_ID,
    workspaceMode: 'new_per_run',
    workspaceId: '',
    baseBranch: '',
    reuseSession: false,
    precheckCommand: '',
    precheckTimeoutSeconds: '60',
    preset: 'weekdays',
    time: '09:00',
    dayOfWeek: '1',
    customSchedule: '',
    savedSchedule: null,
    missedRunGraceMinutes: '720',
    scheduleWarning: null,
    ...overrides
  }
}

export function saveAutomationDraft(draft: AutomationDraft, record: Automation): Automation {
  const rrule =
    draft.preset === 'custom'
      ? draft.customSchedule.trim()
      : buildAutomationCronSchedule({
          preset: draft.preset,
          ...parseDraftTime(draft.time),
          dayOfWeek: Number(draft.dayOfWeek)
        })
  return {
    ...record,
    name: draft.name.trim(),
    prompt: draft.prompt,
    rrule,
    nextRunAt: record.enabled
      ? nextAutomationOccurrenceAfter(rrule, record.dtstart, NOW, record.timezone)
      : record.nextRunAt,
    agentId: draft.agentId,
    launchSurface: draft.launchSurface,
    launchOverrides: draft.launchOverrides,
    extraAgentArgs: draft.extraAgentArgs,
    projectId: draft.projectId,
    workspaceMode: draft.workspaceMode,
    workspaceId: draft.workspaceId || null,
    baseBranch: draft.baseBranch || null,
    setupDecision: draft.setupDecision,
    reuseSession: draft.reuseSession,
    precheck: buildDraftPrecheck(draft),
    missedRunGraceMinutes: Number(draft.missedRunGraceMinutes),
    updatedAt: NOW
  }
}

export function applyTemplate(
  draft: AutomationDraft,
  template: AutomationTemplate
): AutomationDraft {
  return {
    ...draft,
    name: template.name,
    prompt: template.prompt,
    preset: template.preset,
    time: template.time ?? draft.time,
    dayOfWeek: template.dayOfWeek ?? draft.dayOfWeek,
    agentId: template.agentId ?? draft.agentId,
    missedRunGraceMinutes: template.missedRunGraceMinutes ?? draft.missedRunGraceMinutes,
    scheduleWarning: null
  }
}
