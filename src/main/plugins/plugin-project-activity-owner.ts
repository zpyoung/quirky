import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { needsYouOriginNames } from '../../shared/needs-you/needs-you-origin'
import type { NeedsYouItem } from '../../shared/needs-you/needs-you-types'
import type { ProjectActivityWindowTarget } from '../../shared/plugins/project-activity'
import { getNeedsYouLedger } from '../needs-you/needs-you-ledger'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { redactPathsAndSecrets } from './paired-resource-redaction'
import type { PendingDecision, ProjectActivityPort } from './plugin-project-activity'
import { launchedPanelSessions } from './plugin-panel-session-reader'
import { openSessions, type OpenSession } from './plugin-session-inventory'
import { pluginSessionRuntime } from './plugin-session-runtime'
import { rawWorkspaceId } from './plugin-session-workspaces'

const workspaceKey = (id: string) => (id.startsWith('folder:') ? id : `worktree:${id}`)

/** A question can quote a command, so paths and secrets in it stay on its own surface. */
const oneLine = (text: string) =>
  redactPathsAndSecrets(text).replace(/\s+/g, ' ').trim().slice(0, 300)

function decisionOf(item: NeedsYouItem): PendingDecision {
  const hold = parseHoldKey(item.holdKey)
  const workspaceId = item.origin?.worktreeId ?? item.source.worktreeId ?? null
  const { place } = needsYouOriginNames(item)
  return {
    id: item.id,
    title: oneLine(item.title || item.originalText) || 'Decision',
    from: oneLine(place) || 'Quirky',
    since: item.waitStartAt,
    place:
      hold?.kind === 'plugin-approval'
        ? { projectKey: hold.projectKey }
        : { workspaceId: workspaceId && workspaceKey(workspaceId) }
  }
}

function surfaceOf({
  row,
  pane
}: OpenSession): Extract<ProjectActivityWindowTarget, { kind: 'session' }>['surface'] {
  if (pane === 'chat') {
    return { kind: 'chat', sessionId: row.sessionId }
  }
  return pane && { kind: 'terminal', ...pane }
}

/** Reads the sessions and the Needs you list this host already keeps. */
export function projectActivityOwner(
  runtime: QuirkyRuntimeService,
  store: Store,
  showInWindow: (target: ProjectActivityWindowTarget) => boolean,
  profileDirectory?: string
): ProjectActivityPort {
  const host = pluginSessionRuntime(runtime)
  return {
    async sessions(workspaceIds) {
      const folders = workspaceIds.filter((id) => id.startsWith('folder:'))
      const scope = {
        worktreeIds: workspaceIds.filter((id) => !id.startsWith('folder:')).map(rawWorkspaceId),
        folderIds: folders.map(rawWorkspaceId)
      }
      const inFolder = new Set(scope.folderIds)
      return (await openSessions(host, store, scope, [])).map((session) => {
        const { sessionId, workspaceId, workspaceName, title, agent, state } = session.row
        return {
          id: sessionId,
          title: oneLine(title) || 'Agent',
          agent,
          workspaceName,
          state: session.offline ? 'unknown' : state,
          target: {
            kind: 'session',
            workspaceId: inFolder.has(workspaceId) ? `folder:${workspaceId}` : workspaceId,
            surface: surfaceOf(session)
          }
        }
      })
    },
    async launchedSessions(pluginKey, projectKey, workspaceIds) {
      if (!profileDirectory) {
        return []
      }
      const folders = workspaceIds.filter((id) => id.startsWith('folder:'))
      const scope = {
        worktreeIds: workspaceIds.filter((id) => !id.startsWith('folder:')).map(rawWorkspaceId),
        folderIds: folders.map(rawWorkspaceId)
      }
      return launchedPanelSessions(host, store, profileDirectory, pluginKey, projectKey, scope)
    },
    decisions: () =>
      (getNeedsYouLedger()?.snapshot() ?? [])
        .filter(({ counted }) => counted)
        .toSorted((a, b) => a.waitStartAt - b.waitStartAt)
        .map(decisionOf),
    show: showInWindow
  }
}
