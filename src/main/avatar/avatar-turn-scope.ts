import { z } from 'zod'
import {
  avatarTargetKey,
  type AvatarTarget,
  type TurnScope
} from '../../shared/avatar/avatar-types'
import type { AvatarTurnContext } from './avatar-gate-contract'
import { readRepoAppNames } from './avatar-repo-app-names'
import { AVATAR_LOCAL_HOST_ID, type AvatarRpcPort } from './avatar-rpc-port'
import { resolveAvatarTarget, type ResolvedAvatarTarget } from './avatar-target-resolution'

export type TurnScopeLookups = {
  rpc: AvatarRpcPort
  /** This host first, then every connected paired host. */
  hostIds(): string[]
  /** Reuses catalog names on cards; labels never add authority. */
  onTargetLabel?(target: AvatarTarget, label: string): void
  /** Absence of a named destination is authoritative only with complete catalogs. */
  requireCompleteCatalog?: boolean
  /** A typed turn may name the sibling projects in a catalog-backed family. */
  allowProjectFamilies?: boolean
}

const WORKTREE_LIST_LIMIT = 500

const REPO_LIST = z.looseObject({
  repos: z.array(
    z.looseObject({ id: z.string(), displayName: z.string(), path: z.string().optional() })
  )
})
const PROJECT_LIST = z.looseObject({
  projects: z.array(
    z.looseObject({ id: z.string(), displayName: z.string(), sourceRepoIds: z.array(z.string()) })
  )
})
const LINKED_ITEM = z.looseObject({
  identifier: z.string().nullish(),
  linearIdentifier: z.string().nullish(),
  jiraIdentifier: z.string().nullish()
})
const WORKTREE_LIST = z.looseObject({
  worktrees: z.array(
    z.looseObject({
      id: z.string(),
      repoId: z.string(),
      projectId: z.string().nullish(),
      displayName: z.string().nullish(),
      branch: z.string().nullish(),
      linkedLinearIssue: z.string().nullish(),
      linkedItems: z.array(LINKED_ITEM).nullish()
    })
  )
})

type HostCatalog = {
  repos: z.infer<typeof REPO_LIST>['repos']
  projects: z.infer<typeof PROJECT_LIST>['projects']
  workstreams: { id: string; name: string; tracker?: { key: string } | null }[]
  worktrees: z.infer<typeof WORKTREE_LIST>['worktrees']
}

type ScopeSets = {
  repoIds: Set<string>
  projectIds: Set<string>
  workstreamIds: Set<string>
  worktreeIds: Set<string>
  targetKeys: Set<string>
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Whole-word, case-insensitive: `api` matches "the api is down" but not "rapid". */
export function mentionsWholeWord(text: string, word: string | null | undefined): boolean {
  const trimmed = word?.trim()
  if (!trimmed) {
    return false
  }
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}_])`, 'iu').test(
    text
  )
}

async function safeRead<T>(
  rpc: AvatarRpcPort,
  hostId: string,
  method: string,
  params: unknown,
  schema: z.ZodType<T>
): Promise<T | null> {
  try {
    const parsed = schema.safeParse(await rpc.call(hostId, method, params))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

async function readHostCatalog(lookups: TurnScopeLookups, hostId: string): Promise<HostCatalog> {
  const { rpc } = lookups
  const [repos, projects, worktrees] = await Promise.all([
    safeRead(rpc, hostId, 'repo.list', {}, REPO_LIST),
    safeRead(rpc, hostId, 'project.list', {}, PROJECT_LIST),
    safeRead(rpc, hostId, 'worktree.list', { limit: WORKTREE_LIST_LIMIT }, WORKTREE_LIST)
  ])
  if (
    lookups.requireCompleteCatalog &&
    (repos === null || projects === null || worktrees === null)
  ) {
    throw new Error('Cannot establish turn scope from an unavailable catalog')
  }
  return {
    repos: repos?.repos ?? [],
    projects: projects?.projects ?? [],
    workstreams: [],
    worktrees: worktrees?.worktrees ?? []
  }
}

function worktreeTicketKeys(
  worktree: HostCatalog['worktrees'][number]
): (string | null | undefined)[] {
  return [
    worktree.linkedLinearIssue,
    ...(worktree.linkedItems ?? []).flatMap((item) => [
      item.identifier,
      item.linearIdentifier,
      item.jiraIdentifier
    ])
  ]
}

async function workstreamMemberWorktreeIds(): Promise<string[]> {
  return []
}

function addWorktree(sets: ScopeSets, worktree: HostCatalog['worktrees'][number]): void {
  sets.worktreeIds.add(worktree.id)
  sets.repoIds.add(worktree.repoId)
  if (worktree.projectId) {
    sets.projectIds.add(worktree.projectId)
  }
}

export function normalizedName(text: string): string {
  return text
    .replace(/[-_/]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLocaleLowerCase()
}

function namedCatalogNames(
  text: string,
  names: readonly string[],
  allowFamilies = false
): Set<string> {
  const catalog = names.map(normalizedName)
  const normalizedText = normalizedName(text)
  const selected = new Set<string>()
  const specificAliases = new Set(catalog)
  for (const name of catalog) {
    const words = name.split(' ')
    for (let index = 0; index < words.length; index += 1) {
      const alias = words.slice(index).join(' ')
      if (
        alias.length >= 3 &&
        catalog.filter((other) => other === alias || other.endsWith(` ${alias}`)).length === 1
      ) {
        specificAliases.add(alias)
        if (mentionsWholeWord(normalizedText, alias)) {
          selected.add(name)
        }
      }
    }
  }
  if (!allowFamilies) {
    return selected
  }
  // a specific member name must not also select the rest of its family
  let groupText = normalizedText
  for (const alias of [...specificAliases].sort((a, b) => b.length - a.length)) {
    groupText = groupText.replace(
      new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(alias)}(?![\\p{L}\\p{N}_])`, 'giu'),
      ' '
    )
  }
  for (const name of catalog) {
    const words = name.split(' ')
    for (let end = 1; end < words.length; end += 1) {
      const prefix = words.slice(0, end).join(' ')
      const members = catalog.filter((other) => other.startsWith(`${prefix} `))
      const children = members.map((member) => member.slice(prefix.length + 1).split(' ')[0])
      if (new Set(members).size < 2 || new Set(children).size !== members.length) {
        continue
      }
      for (let start = 1; start < end; start += 1) {
        const alias = words.slice(start, end).join(' ')
        if (
          alias.length >= 3 &&
          mentionsWholeWord(groupText, alias) &&
          catalog.filter((other) => mentionsWholeWord(other, alias)).length === members.length
        ) {
          for (const member of members) {
            selected.add(member)
          }
        }
      }
    }
  }
  return selected
}

const FOLDER_LIST = z.looseObject({
  folderWorkspaces: z.array(z.looseObject({ name: z.string() }))
})

/**
 * Repos whose own app name the text uses, when no other repo, project or folder workspace on the
 * host claims it. Nothing when any of those names could not be read.
 */
async function reposNamedByAppName(
  lookups: TurnScopeLookups,
  hostId: string,
  catalog: HostCatalog,
  text: string
): Promise<string[]> {
  const [appNames, folders] = await Promise.all([
    readRepoAppNames(lookups.rpc, hostId, catalog.repos),
    safeRead(lookups.rpc, hostId, 'folderWorkspace.list', {}, FOLDER_LIST)
  ])
  if (appNames === null || folders === null) {
    return []
  }
  const normalizedText = normalizedName(text)
  const claims = (owner: string, name: string): boolean =>
    mentionsWholeWord(normalizedName(owner), name)
  const owners = (name: string): Set<string> => {
    const claimed = new Set<string>()
    for (const repo of catalog.repos) {
      const names = [repo.displayName, ...(appNames.get(repo.id)?.claimed ?? [])]
      if (names.some((owner) => claims(owner, name))) {
        claimed.add(`repo:${repo.id}`)
      }
    }
    for (const project of catalog.projects) {
      if (claims(project.displayName, name)) {
        const repos = project.sourceRepoIds.length > 0 ? project.sourceRepoIds : [project.id]
        for (const id of repos) {
          claimed.add(`repo:${id}`)
        }
      }
    }
    for (const folder of folders.folderWorkspaces) {
      if (claims(folder.name, name)) {
        claimed.add(`folder:${folder.name}`)
      }
    }
    return claimed
  }
  return catalog.repos
    .filter((repo) =>
      (appNames.get(repo.id)?.naming ?? []).some((appName) => {
        const name = normalizedName(appName)
        if (!mentionsWholeWord(normalizedText, name)) {
          return false
        }
        const claimed = owners(name)
        return claimed.size === 1 && claimed.has(`repo:${repo.id}`)
      })
    )
    .map((repo) => repo.id)
}

async function addUserTurnHost(
  lookups: TurnScopeLookups,
  hostId: string,
  ctx: AvatarTurnContext,
  sets: ScopeSets
): Promise<void> {
  const catalog = await readHostCatalog(lookups, hostId)
  const text = ctx.userText ?? ''
  const repoNames = namedCatalogNames(
    text,
    catalog.repos.map((repo) => repo.displayName),
    lookups.allowProjectFamilies
  )
  const projectNames = namedCatalogNames(
    text,
    catalog.projects.map((project) => project.displayName),
    lookups.allowProjectFamilies
  )
  const screenWorktreeId =
    ctx.screenContext !== null && (ctx.screenContext.hostId ?? AVATAR_LOCAL_HOST_ID) === hostId
      ? ctx.screenContext.worktreeId
      : null
  for (const repo of catalog.repos) {
    lookups.onTargetLabel?.(
      { kind: 'repo', id: repo.id, hostId, repoId: repo.id },
      repo.displayName
    )
    if (
      mentionsWholeWord(text, repo.displayName) ||
      repoNames.has(normalizedName(repo.displayName))
    ) {
      sets.repoIds.add(repo.id)
    }
  }
  for (const repoId of await reposNamedByAppName(lookups, hostId, catalog, text)) {
    sets.repoIds.add(repoId)
  }
  for (const project of catalog.projects) {
    if (
      mentionsWholeWord(text, project.displayName) ||
      projectNames.has(normalizedName(project.displayName))
    ) {
      sets.projectIds.add(project.id)
    }
  }
  for (const worktree of catalog.worktrees) {
    const repoName = catalog.repos.find((repo) => repo.id === worktree.repoId)?.displayName
    const name = worktree.displayName || worktree.branch
    const label = [repoName, name].filter((part) => part).join(' / ')
    if (label) {
      lookups.onTargetLabel?.(
        { kind: 'worktree', id: worktree.id, hostId, repoId: worktree.repoId },
        label
      )
    }
    const named =
      mentionsWholeWord(text, worktree.displayName) ||
      mentionsWholeWord(text, worktree.branch) ||
      worktreeTicketKeys(worktree).some((key) => mentionsWholeWord(text, key))
    if (named || worktree.id === screenWorktreeId) {
      addWorktree(sets, worktree)
    }
  }
  if (screenWorktreeId !== null) {
    sets.worktreeIds.add(screenWorktreeId)
  }
  await Promise.all(
    catalog.workstreams.map(async (workstream) => {
      const named =
        mentionsWholeWord(text, workstream.name) || mentionsWholeWord(text, workstream.tracker?.key)
      const members = named || screenWorktreeId !== null ? await workstreamMemberWorktreeIds() : []
      if (named || (screenWorktreeId !== null && members.includes(screenWorktreeId))) {
        sets.workstreamIds.add(workstream.id)
        for (const id of members) {
          sets.worktreeIds.add(id)
        }
      }
    })
  )
}

/** Parses `avatarTargetKey`. Host ids are `local`, `ssh:<x>` or `runtime:<x>`; ids may hold colons. */
export function targetFromKey(key: string): AvatarTarget | null {
  const kindEnd = key.indexOf(':')
  if (kindEnd <= 0) {
    return null
  }
  const kind = key.slice(0, kindEnd)
  const rest = key.slice(kindEnd + 1)
  const hostSegments = rest.startsWith('ssh:') || rest.startsWith('runtime:') ? 2 : 1
  let hostEnd = -1
  for (let segment = 0; segment < hostSegments; segment += 1) {
    hostEnd = rest.indexOf(':', hostEnd + 1)
    if (hostEnd < 0) {
      return null
    }
  }
  const hostId = rest.slice(0, hostEnd)
  const id = rest.slice(hostEnd + 1)
  if (id.length === 0) {
    return null
  }
  switch (kind) {
    case 'worktree':
    case 'workstream':
    case 'loop':
    case 'watcher':
    case 'automation':
    case 'repo':
      return { kind, hostId, id, repoId: null }
    default:
      return null
  }
}

async function addInboxTurnTargets(
  rpc: AvatarRpcPort,
  ctx: AvatarTurnContext,
  sets: ScopeSets
): Promise<void> {
  await Promise.all(
    ctx.batchTargetKeys.map(async (key) => {
      sets.targetKeys.add(key)
      const target = targetFromKey(key)
      if (target === null) {
        return
      }
      try {
        const resolved = await resolveAvatarTarget(rpc, target)
        if (resolved.context.repoId !== null) {
          sets.repoIds.add(resolved.context.repoId)
        }
        if (resolved.context.workstreamId !== null) {
          sets.workstreamIds.add(resolved.context.workstreamId)
        }
      } catch {
        // an unreadable target keeps only its own key in scope
      }
    })
  )
}

/**
 * The turn's read-only scope. A user turn holds what your screen context shows and every repo,
 * project, workstream and worktree your message names as a whole word on any connected host; an
 * inbox turn holds the waking batch's targets and their repos and workstreams.
 */
export async function buildTurnScope(
  ctx: AvatarTurnContext,
  lookups: TurnScopeLookups
): Promise<TurnScope> {
  const sets: ScopeSets = {
    repoIds: new Set(),
    projectIds: new Set(),
    workstreamIds: new Set(),
    worktreeIds: new Set(),
    targetKeys: new Set()
  }
  await (ctx.origin === 'user'
    ? Promise.all(lookups.hostIds().map((hostId) => addUserTurnHost(lookups, hostId, ctx, sets)))
    : addInboxTurnTargets(lookups.rpc, ctx, sets))
  return {
    turnId: ctx.turnId,
    origin: ctx.origin,
    repoIds: [...sets.repoIds],
    projectIds: [...sets.projectIds],
    workstreamIds: [...sets.workstreamIds],
    worktreeIds: [...sets.worktreeIds],
    targetKeys: [...sets.targetKeys]
  }
}

/** True when the scope lists the target's key, its worktree, or its repo, project or workstream. */
export function targetInTurnScope(scope: TurnScope, resolved: ResolvedAvatarTarget): boolean {
  const { target, context, worktreeId } = resolved
  return (
    scope.targetKeys.includes(avatarTargetKey(target)) ||
    (worktreeId !== null && scope.worktreeIds.includes(worktreeId)) ||
    (context.repoId !== null && scope.repoIds.includes(context.repoId)) ||
    (context.projectId !== null && scope.projectIds.includes(context.projectId)) ||
    (context.workstreamId !== null && scope.workstreamIds.includes(context.workstreamId))
  )
}

/**
 * One scope per turn, built on first use and dropped when the turn ends or another begins. It
 * also keeps which agents the turn read, so a later action that falls outside the turn's scope can
 * be labelled as possibly prompted by what those agents said.
 */
export class TurnScopeCache {
  private current: { turnId: string; scope: Promise<TurnScope> } | null = null
  private agentReads: { turnId: string; targets: string[] } | null = null

  get(
    ctx: AvatarTurnContext,
    build: (ctx: AvatarTurnContext) => Promise<TurnScope>
  ): Promise<TurnScope> {
    if (this.current?.turnId !== ctx.turnId) {
      this.current = { turnId: ctx.turnId, scope: build(ctx) }
    }
    return this.current.scope
  }

  /** Notes that the turn read this agent; `label` names it for a card, newest last. */
  recordAgentRead(turnId: string, label: string): void {
    if (this.agentReads?.turnId !== turnId) {
      this.agentReads = { turnId, targets: [] }
    }
    this.agentReads.targets = [...this.agentReads.targets.filter((read) => read !== label), label]
  }

  /** The agents the turn has read so far, oldest first. */
  agentReadTargets(turnId: string): readonly string[] {
    return this.agentReads?.turnId === turnId ? this.agentReads.targets : []
  }

  end(turnId: string): void {
    if (this.current?.turnId === turnId) {
      this.current = null
    }
    if (this.agentReads?.turnId === turnId) {
      this.agentReads = null
    }
  }
}

function paramText(params: unknown, key: string): string | null {
  const record = z.looseObject({}).safeParse(params)
  const value = record.success ? Reflect.get(record.data, key) : undefined
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * How a card names the agent text a read returned, or null when the method returns none. These
 * are the reads whose text an agent wrote and could use to prompt what the avatar does next.
 */
export function agentReadLabel(method: string, params: unknown): string | null {
  switch (method) {
    case 'agentSession.history': {
      const id = paramText(params, 'sessionId')
      return id === null ? 'a chat' : `chat ${id}`
    }
    case 'terminal.read': {
      const handle = paramText(params, 'terminal')
      return handle === null ? 'a terminal' : `terminal ${handle}`
    }
    case 'orchestration.workerRead': {
      const dispatch = paramText(params, 'dispatch')
      return dispatch === null ? 'a worker' : `worker ${dispatch}`
    }
    case 'orchestration.workerList':
      return 'the worker list'
    case 'ask.snapshot':
      return 'the pending questions'
    default:
      return null
  }
}
