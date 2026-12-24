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

function wholeWorkName(name: string | null | undefined): string[] {
  const parts = normalized((name ?? '').split('/').at(-1) ?? '').split(' ')
  return parts.slice(parts.findLastIndex((part) => /\p{N}/u.test(part)) + 1)
}

function isWork(text: string, name: string | null | undefined): boolean {
  const whole = wholeWorkName(name)
  return whole.length >= 2 && normalized(text) === whole.join(' ')
}

function namesWork(text: string, name: string | null | undefined): boolean {
  const parts = normalized(name ?? '').split(' ')
  const wholeName = wholeWorkName(name)
  if (wholeName.length >= 2 && mentionsWholeWord(normalized(text), wholeName.join(' '))) {
    return true
  }
  return parts.some((_, index) => {
    const subject = parts.slice(index)
    return subject.length >= 3 && mentionsWholeWord(normalized(text), subject.join(' '))
  })
}

/**
 * Binds `tried`, the whole name of the work the user tried, to one recently reported workspace, never
 * to project names in agent prose. Naming work of any other project in either text fails.
 */
export async function reportedIssueProject(
  svc: AvatarGateServices,
  frame: CallFrame,
  projectKey: string,
  tried: string,
  instruction: string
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
  const named = new Set<string>()
  const reported = new Set<string>()
  const record = (key: string, isReported: boolean): void => {
    named.add(key)
    if (isReported) {
      reported.add(key)
    }
  }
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
          ![worktree.displayName, worktree.branch].some(
            (name) => isWork(tried, name) || namesWork(instruction, name)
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
        record(JSON.stringify([hostId, `project:${owners[0].id}`]), reportedIds.has(worktree.id))
      }
      for (const folder of folders.folderWorkspaces) {
        const key = folderWorkspaceKey(folder.id)
        if (isWork(tried, folder.name) || namesWork(instruction, folder.name)) {
          record(JSON.stringify([hostId, key]), reportedIds.has(key))
        }
      }
    }
  } catch {
    return false
  }
  const target = JSON.stringify([frame.hostId, projectKey])
  return named.size === 1 && named.has(target) && reported.has(target)
}
