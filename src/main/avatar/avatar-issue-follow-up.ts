import { z } from 'zod'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { AvatarGateServices, CallFrame } from './avatar-gate-services'
import { mentionsWholeWord } from './avatar-turn-scope'

const RECENT_REPORT_MS = 24 * 60 * 60 * 1000
const WORKTREES = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      id: z.string(),
      repoId: z.string(),
      projectId: z.string().nullish(),
      displayName: z.string().nullish(),
      branch: z.string().nullish()
    })
  )
})
const PROJECTS = z.looseObject({
  projects: z.array(z.looseObject({ id: z.string(), sourceRepoIds: z.array(z.string()) }))
})

const FOLDERS = z.looseObject({
  folderWorkspaces: z.array(z.looseObject({ id: z.string(), name: z.string() }))
})

function normalized(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[-_/]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .toLowerCase()
    .trim()
}

function namesWork(text: string, name: string | null | undefined): boolean {
  const parts = normalized(name ?? '').split(' ')
  const nameParts = normalized((name ?? '').split('/').at(-1) ?? '').split(' ')
  const lastNumber = nameParts.findLastIndex((part) => /\p{N}/u.test(part))
  const wholeName = nameParts.slice(lastNumber + 1)
  if (wholeName.length >= 2 && mentionsWholeWord(normalized(text), wholeName.join(' '))) {
    return true
  }
  return parts.some((_, index) => {
    const subject = parts.slice(index)
    return subject.length >= 3 && mentionsWholeWord(normalized(text), subject.join(' '))
  })
}

/** Binds a named follow-up to one recently reported workspace, never to project names in agent prose. */
export async function reportedIssueProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string
): Promise<boolean> {
  const now = svc.now()
  const reports = svc.deps.stores.inbox
    .listByState(['resolved', 'settled', 'delivered-direct'])
    .filter(
      (item) =>
        ['finished', 'agent-finished', 'pr-merged'].includes(item.kind) &&
        item.source.worktreeId &&
        item.updatedAt <= now &&
        now - item.updatedAt <= RECENT_REPORT_MS
    )
  const matches = new Set<string>()
  try {
    for (const hostId of new Set(reports.map((item) => item.hostId))) {
      const [worktrees, projects, folders] = await Promise.all([
        svc.deps.rpc
          .call(hostId, 'worktree.list', { limit: 500 })
          .then((value) => WORKTREES.parse(value)),
        svc.deps.rpc.call(hostId, 'project.list', {}).then((value) => PROJECTS.parse(value)),
        svc.deps.rpc.call(hostId, 'folderWorkspace.list', {}).then((value) => FOLDERS.parse(value))
      ])
      if (worktrees.worktrees.length >= 500) {
        return false
      }
      const reportedIds = new Set(
        reports.filter((item) => item.hostId === hostId).map((item) => item.source.worktreeId)
      )
      for (const worktree of worktrees.worktrees) {
        if (
          !reportedIds.has(worktree.id) ||
          !(
            namesWork(frame.turn?.userText ?? '', worktree.displayName) ||
            namesWork(frame.turn?.userText ?? '', worktree.branch)
          )
        ) {
          continue
        }
        const owners = worktree.projectId
          ? projects.projects.filter((project) => project.id === worktree.projectId)
          : projects.projects.filter((project) => project.sourceRepoIds.includes(worktree.repoId))
        if (owners.length !== 1) {
          return false
        }
        matches.add(JSON.stringify([hostId, `project:${owners[0].id}`]))
      }
      for (const folder of folders.folderWorkspaces) {
        const key = folderWorkspaceKey(folder.id)
        if (reportedIds.has(key) && namesWork(frame.turn?.userText ?? '', folder.name)) {
          matches.add(JSON.stringify([hostId, key]))
        }
      }
    }
  } catch {
    return false
  }
  return matches.size === 1 && matches.has(JSON.stringify([frame.hostId, projectKey]))
}
