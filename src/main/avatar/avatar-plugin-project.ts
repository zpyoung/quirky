import { z } from 'zod'
import type { AvatarRuleContext } from '../../shared/avatar/avatar-rules'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { buildTurnScope, mentionsWholeWord } from './avatar-turn-scope'

const PROJECTS = z.looseObject({
  projects: z.array(
    z.looseObject({
      id: z.string(),
      displayName: z.string(),
      sourceRepoIds: z.array(z.string())
    })
  )
})
const FOLDERS = z.looseObject({
  folderWorkspaces: z.array(z.looseObject({ id: z.string(), name: z.string() }))
})

/** Resolves the plugin's project on its owning host; names alone never authorize a write. */
export async function avatarPluginProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string,
  allowProjectFamilies = false
): Promise<{ context: AvatarRuleContext; label: string; inScope: boolean } | null> {
  const { rpc } = svc.deps
  const turn = frame.turn
  try {
    if (projectKey.startsWith('project:')) {
      const { projects } = PROJECTS.parse(await rpc.call(frame.hostId, 'project.list', {}))
      const project = projects.find((candidate) => `project:${candidate.id}` === projectKey)
      if (project === undefined) {
        return null
      }
      const [repoId] = project.sourceRepoIds
      const uniqueRepo =
        repoId !== undefined &&
        project.sourceRepoIds.length === 1 &&
        projects.filter((candidate) => candidate.sourceRepoIds.includes(repoId)).length === 1
      const scope =
        turn?.origin === 'user'
          ? await buildTurnScope(turn, {
              rpc,
              hostIds: () => [frame.hostId],
              allowProjectFamilies
            })
          : null
      return {
        label: project.displayName,
        context: {
          workstreamId: null,
          repoId: project.sourceRepoIds.length === 1 ? repoId : null,
          projectId: project.id
        },
        inScope:
          scope !== null &&
          (scope.projectIds.includes(project.id) || (uniqueRepo && scope.repoIds.includes(repoId)))
      }
    }
    const { folderWorkspaces } = FOLDERS.parse(
      await rpc.call(frame.hostId, 'folderWorkspace.list', {})
    )
    const folder = folderWorkspaces.find(
      (candidate) => folderWorkspaceKey(candidate.id) === projectKey
    )
    if (folder === undefined) {
      return null
    }
    const screen = turn?.screenContext
    return {
      label: folder.name,
      context: { workstreamId: null, repoId: null, projectId: null },
      inScope:
        turn?.origin === 'user' &&
        ((folderWorkspaces.filter((candidate) => candidate.name === folder.name).length === 1 &&
          mentionsWholeWord(turn.userText ?? '', folder.name)) ||
          (screen !== null &&
            screen !== undefined &&
            (screen.hostId ?? AVATAR_LOCAL_HOST_ID) === frame.hostId &&
            screen.worktreeId === projectKey))
    }
  } catch {
    return null
  }
}
