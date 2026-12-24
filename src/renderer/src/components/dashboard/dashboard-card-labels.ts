import {
  getAgentRowPrimaryText,
  isQuirkyDispatchPrompt,
  orchestrationLabelsMatchLiveDispatch
} from '@/lib/agent-row-primary-text'
import { getAgentRowConversationName } from '../../../../shared/agent-row-conversation-name'
import { isKnownHarnessInjectedUserTurnText } from '../../../../shared/harness-injected-user-turns'
import {
  isAvatarHomeFolderPath,
  isBotHomeFolderPath
} from '../../../../shared/avatar/avatar-home-paths'
import { parseScreenContextEnvelope } from '../../../../shared/avatar/avatar-envelopes'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import { DASHBOARD_MAX_LABEL_LENGTH } from '../../../../shared/dashboard-snapshot'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import type { TerminalLayoutSnapshot } from '../../../../shared/terminal-tab-types'
import { resolveAgentRowPaneLiveTitle } from './agent-row-pane-live-title'
import type { DashboardAgentRow } from './useDashboardData'

type TaskEntry = Pick<AgentStatusEntry, 'prompt' | 'orchestration'>

const COORDINATOR_LABEL = /^(?:please\s+)?carry out this task from my Quirky\b/i
const AVATAR_LABEL = /^from the user['’ ]s avatar\b/i
const AVATAR_REQUEST =
  /\bthe user (?:asked(?: for you(?:, [^:]+)?)?|said(?: of [^:]+)?|says|asks):\s*/i
const AVATAR_MESSAGE = /^from your avatar:\s*/i
const BRIEF_LABEL = /^read and carry out the brief at(?:\s|$)/i
const PASTED_CONTENT_OPEN = /^<pasted_content(?: id="[^"<>\r\n]{1,64}")?>\s*/
const PASTED_CONTENT_CLOSE = /\s*<\/pasted_content(?: id="[^"<>\r\n]{1,64}")?>$/

function isHandoffLabel(value: string): boolean {
  return (
    isKnownHarnessInjectedUserTurnText(value) ||
    COORDINATOR_LABEL.test(value) ||
    AVATAR_LABEL.test(value) ||
    /^from your avatar\b/i.test(value) ||
    BRIEF_LABEL.test(value) ||
    /^(?:<pasted_content\b|pasted content\b)/i.test(value) ||
    /^you are\s/i.test(value) ||
    /^(?:<screen-context>|<inbox-batch\b|\[Quirky ping from\b)/i.test(value)
  )
}

function withoutPastedPreviewEnvelope(text: string): string {
  const open = PASTED_CONTENT_OPEN.exec(text)
  if (!open) {
    return text
  }
  // status previews fold newlines and can truncate anywhere in the closing tag
  const body = text.slice(open[0].length)
  const closeIndex = body.lastIndexOf('<')
  if (closeIndex === -1) {
    return body
  }
  const close = body.slice(closeIndex).trimEnd()
  return '</pasted_content'.startsWith(close) || /^<\/pasted_content\b[^<>]*>?$/.test(close)
    ? body.slice(0, closeIndex).trimEnd()
    : body
}

/** The user's task text without coordinator or avatar delivery instructions. */
export function dashboardPromptText(entry: TaskEntry): string {
  const text = withoutPastedPreviewEnvelope(
    parseScreenContextEnvelope(getAgentRowPrimaryText(entry)).rest
  )
    .replace(PASTED_CONTENT_CLOSE, '')
    .replace(AVATAR_MESSAGE, '')
    .trim()
  if (AVATAR_LABEL.test(text)) {
    const request = AVATAR_REQUEST.exec(text)
    return request
      ? text
          .slice(request.index + request[0].length)
          .replace(/^["“]|["”]$/g, '')
          .trim()
      : ''
  }
  return isHandoffLabel(text) ? '' : text
}

/** Prefer the dispatched job's label to its instruction preview. */
export function dashboardTaskText(entry: TaskEntry): string {
  const dispatchName =
    !isQuirkyDispatchPrompt(entry.prompt) || orchestrationLabelsMatchLiveDispatch(entry)
      ? nonEmpty(entry.orchestration?.taskTitle) || nonEmpty(entry.orchestration?.displayName)
      : undefined
  return dispatchName || dashboardPromptText(entry)
}

export function rowTask(row: DashboardAgentRow): string {
  return dashboardTaskText(row.entry)
}

/** Only assistant prose belongs in the board's conversation preview. */
export function dashboardAgentMessage(
  entry: Pick<AgentStatusEntry, 'lastAssistantMessage' | 'lastAssistantMessageIsToolOutput'>
): string | undefined {
  return entry.lastAssistantMessageIsToolOutput ? undefined : nonEmpty(entry.lastAssistantMessage)
}

export function nonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = (value ?? '').trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Why: these labels come from unbounded sources (`terminal rename`, OSC titles,
 *  display names). Over the validator's bound the card would be dropped. */
export function boundedLabel(value: string): string {
  return value.length > DASHBOARD_MAX_LABEL_LENGTH
    ? value.slice(0, DASHBOARD_MAX_LABEL_LENGTH)
    : value
}

export function boundedLabelOrUndefined(value: string | undefined): string | undefined {
  return value === undefined ? undefined : boundedLabel(value)
}

/** Mirrors useAgentRowConversationName so the board and the sidebar label the
 *  same agent with the same name, replacing inferred handoff boilerplate with the job. */
export function rowConversationName(
  row: DashboardAgentRow,
  generatedTitlesEnabled: boolean,
  layout: TerminalLayoutSnapshot | undefined,
  paneTitles: Record<number, string> | undefined,
  workspace?: { worktreeName: string; repoName: string; path?: string }
): string | undefined {
  const parentPaneKey = row.entry.orchestration?.parentPaneKey
  // Why: a child row rendered on its parent's tab does not own that tab's name.
  if (
    row.lineage?.depth === 1 &&
    parentPaneKey !== undefined &&
    parsePaneKey(parentPaneKey)?.tabId === row.tab.id
  ) {
    return undefined
  }
  const paneLiveTitle = resolveAgentRowPaneLiveTitle(
    layout,
    paneTitles,
    parsePaneKey(row.paneKey)?.leafId
  )
  const customTitle = nonEmpty(row.tab.customTitle)
  const taskId = row.entry.orchestration?.taskId
  const workerLaunchTitle =
    customTitle !== undefined &&
    (taskId !== undefined
      ? customTitle === `worker-${taskId}`
      : /^worker-task_[0-9a-f]+$/.test(customTitle))
  const name =
    getAgentRowConversationName(
      workerLaunchTitle ? { ...row.tab, customTitle: null } : row.tab,
      row.agentType,
      generatedTitlesEnabled,
      paneLiveTitle,
      row.entry.providerSession?.id
    ) ?? undefined
  const providerTitle = row.tab.aiVaultTitle
  const explicitlyNamed =
    (!workerLaunchTitle && customTitle) ||
    nonEmpty(row.tab.quickCommandLabel) ||
    (providerTitle?.kind === 'named' &&
      nonEmpty(providerTitle.title) &&
      providerTitle.agent === row.agentType &&
      providerTitle.sessionId === row.entry.providerSession?.id)
  if (explicitlyNamed) {
    return name
  }
  if (isAvatarHomeFolderPath(workspace?.path) && !isBotHomeFolderPath(workspace?.path)) {
    return workspace?.worktreeName
  }
  const dispatchName = orchestrationLabelsMatchLiveDispatch(row.entry)
    ? nonEmpty(row.entry.orchestration?.taskTitle) || nonEmpty(row.entry.orchestration?.displayName)
    : undefined
  if (dispatchName) {
    return dispatchName
  }
  if (workerLaunchTitle) {
    return row.startedAt === 0 ? undefined : nonEmpty(dashboardTaskText(row.entry))
  }
  const promptSeed =
    workspace !== undefined &&
    name !== undefined &&
    !isHandoffLabel(name) &&
    ((providerTitle?.kind === 'fallback' &&
      providerTitle.agent === row.agentType &&
      providerTitle.sessionId === row.entry.providerSession?.id &&
      name === providerTitle.title.trim()) ||
      name.toLocaleLowerCase() === nonEmpty(row.entry.prompt)?.toLocaleLowerCase())
  const workspaceName =
    workspace !== undefined && (name === workspace.worktreeName || name === workspace.repoName)
  if (name && !isHandoffLabel(name) && !promptSeed && !workspaceName) {
    return name
  }
  const primaryWorkspace =
    workspace !== undefined &&
    (/^(?:main|master)$/i.test(workspace.worktreeName) ||
      workspace.worktreeName === workspace.repoName)
  if (promptSeed && !primaryWorkspace) {
    return undefined
  }
  const task = row.startedAt === 0 ? undefined : nonEmpty(dashboardTaskText(row.entry))
  return (
    (name || primaryWorkspace ? task : undefined) ||
    (name && !workspaceName ? nonEmpty(dashboardPromptText({ prompt: name })) : undefined) ||
    (primaryWorkspace ? workspace?.repoName : undefined)
  )
}
