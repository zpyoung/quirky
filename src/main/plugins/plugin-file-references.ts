import { basename, join, relative } from 'node:path'
import {
  FILE_REFERENCE_LIMITS,
  fileReferenceInspectParams,
  fileReferenceInspectResult,
  fileReferenceOpenParams,
  fileReferenceOpenResult,
  fileReferencePickParams,
  fileReferencePickResult,
  type FileItem,
  type FileReference,
  type FileReferenceInspection,
  type FileReferenceOpenResult,
  type FileReferencePickResult
} from '../../shared/plugins/file-references'
import type { ExternalFileHandles } from './external-file-handle'
import {
  externalFileAt,
  linesAt,
  locateExternal,
  locateInWorkspace,
  type Located
} from './file-reference-location'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  approvedCatalog,
  holdsProjectGrant,
  projectWorkspaceIds,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'

/** Leaves room before the command that asked runs out of time. */
const CHOOSING_MS = 20_000
const PLACE_DEADLINE_MS = 5000
/** A command can inspect twice within its own time limit. */
const INSPECT_DEADLINE_MS = 10_000

export type FileReferenceMethod =
  | 'fileReferences.pick'
  | 'fileReferences.inspect'
  | 'fileReferences.open'

export type FileReferencesPort = {
  resolveWorkspace: (workspaceId: string) => Promise<ResolvedSnapshotWorkspace>
  handles: ExternalFileHandles
  /** Only an app with a window has these. Without them, picking and opening are unsupported. */
  desktop?: {
    choose: (item: FileItem) => Promise<string | null>
    openFile: (workspaceId: string, path: string, line?: number) => Promise<void>
    openFolder: (workspaceId: string, absolutePath: string) => void
    /** Shows an item outside the workspaces without running it. */
    showExternal: (absolutePath: string) => void
  }
}

type FileReferenceDeps = {
  fileReferences?: FileReferencesPort
  projectGrants?: ProjectGrantsSource
}
type Project = { pluginKey: string; projectKey: string; workspaceIds: string[] }
type Workspace = { id: string; name: string; root: string }
/** Where an available item was found. It never leaves this host. */
type Place = { workspaceId?: string; path: string; absolutePath: string }
type Inspected = { result: FileReferenceInspection; at?: Place }

type PendingPick = {
  operationId: string
  projectKey: string
  generation: string | undefined
  chosen: Promise<string | null>
  settled: boolean
}

function declaresFileReferences({ manifest }: ValidDiscoveredPlugin): boolean {
  return (
    manifest.requires?.fileReferences === 1 &&
    manifest.requires.projects === 1 &&
    manifest.requires.invocation === 1 &&
    manifest.capabilities.some(({ kind }) => kind === 'projects:read') &&
    manifest.capabilities.some(({ kind }) => kind === 'fileReferences:use')
  )
}

/** Names, checks and opens files for plugins that never learn what is in them or where they are. */
export class PluginFileReferences {
  private readonly picks = new Map<string, PendingPick>()

  constructor(
    private readonly catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: FileReferenceDeps = {}
  ) {}

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: FileReferenceMethod,
    input: unknown,
    check: () => void
  ) {
    const { fileReferences: port } = this.deps
    if (!port) {
      throw new Error('unsupported_contract')
    }
    switch (method) {
      case 'fileReferences.pick':
        return fileReferencePickResult.parse(
          await this.pick(plugin, fileReferencePickParams.parse(input), port, check)
        )
      case 'fileReferences.inspect': {
        const { projectKey, references } = fileReferenceInspectParams.parse(input)
        const project = await this.authorize(plugin, projectKey, check)
        const found = await inspectAll(port, project, references)
        await this.authorize(plugin, projectKey, check)
        return fileReferenceInspectResult.parse({ results: found.map(({ result }) => result) })
      }
      case 'fileReferences.open':
        return fileReferenceOpenResult.parse(
          await this.open(plugin, fileReferenceOpenParams.parse(input), port, check)
        )
    }
  }

  revokePlugin(pluginKey: string): void {
    this.picks.delete(pluginKey)
  }

  private requireGrant(plugin: ValidDiscoveredPlugin, projectKey: string): void {
    if (
      !declaresFileReferences(plugin) ||
      !holdsProjectGrant(plugin, projectKey, this.deps.projectGrants)
    ) {
      throw new Error('scope_denied')
    }
  }

  /** The project's workspaces now, so one that was removed or moved away stops counting at once. */
  private async authorize(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<Project> {
    check()
    this.requireGrant(plugin, projectKey)
    if (!this.catalog) {
      throw new Error('unsupported_contract')
    }
    const identities = await this.catalog().catch(() => {
      throw new Error('catalog_unavailable')
    })
    check()
    this.requireGrant(plugin, projectKey)
    const approved = approvedCatalog(identities, [...(plugin.projectScopes ?? [])])
    return {
      pluginKey: plugin.pluginKey,
      projectKey,
      workspaceIds: projectWorkspaceIds(approved, projectKey)
    }
  }

  private async pick(
    plugin: ValidDiscoveredPlugin,
    request: { projectKey: string; operationId: string; item: FileItem },
    port: FileReferencesPort,
    check: () => void
  ): Promise<FileReferencePickResult> {
    const { projectKey, operationId, item } = request
    const { pluginKey, generation } = plugin
    await this.authorize(plugin, projectKey, check)
    if (!port.desktop) {
      return { status: 'unsupported' }
    }
    let pick = this.picks.get(pluginKey)
    if (
      pick?.operationId !== operationId ||
      pick.projectKey !== projectKey ||
      pick.generation !== generation
    ) {
      if (pick && !pick.settled) {
        return { status: 'busy' }
      }
      const opened: PendingPick = {
        operationId,
        projectKey,
        generation,
        chosen: port.desktop.choose(item).catch(() => null),
        settled: false
      }
      void opened.chosen.then(() => {
        opened.settled = true
      })
      this.picks.set(pluginKey, opened)
      pick = opened
    }
    const answer = await beforeDeadline(
      pick.chosen.then((path) => ({ path })),
      CHOOSING_MS
    )
    if (!answer) {
      return { status: 'choosing' }
    }
    const project = await this.authorize(plugin, projectKey, check)
    if (answer.path === null) {
      return { status: 'cancelled' }
    }
    const placed = await beforeDeadline(
      placeOf(port, project, answer.path).catch(() => null),
      PLACE_DEADLINE_MS
    )
    await this.authorize(plugin, projectKey, check)
    return placed ?? { status: 'unavailable' }
  }

  private async open(
    plugin: ValidDiscoveredPlugin,
    request: { projectKey: string; reference: FileReference },
    port: FileReferencesPort,
    check: () => void
  ): Promise<FileReferenceOpenResult> {
    const { projectKey, reference } = request
    const project = await this.authorize(plugin, projectKey, check)
    if (!port.desktop) {
      return { opened: false, result: { state: 'unsupported' } }
    }
    const [{ result, at }] = await inspectAll(port, project, [reference])
    await this.authorize(plugin, projectKey, check)
    if (!at) {
      return { opened: false, result }
    }
    try {
      if (at.workspaceId === undefined) {
        port.desktop.showExternal(at.absolutePath)
      } else if (result.item === 'folder') {
        port.desktop.openFolder(at.workspaceId, at.absolutePath)
      } else {
        await port.desktop.openFile(at.workspaceId, at.path, reference.lines?.start)
      }
    } catch {
      // The error names the file's absolute path, so none of it goes back.
      return { opened: false, result }
    }
    return { opened: true, result }
  }
}

async function beforeDeadline<T>(work: Promise<T>, milliseconds: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), milliseconds)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

type LocalWorkspaces = (workspaceId: string) => Promise<Workspace | 'gone' | 'remote'>

function localWorkspaces(port: FileReferencesPort): LocalWorkspaces {
  const known = new Map<string, ReturnType<LocalWorkspaces>>()
  return (id) => {
    const answer =
      known.get(id) ??
      port.resolveWorkspace(id).then((workspace) =>
        // A remote path is never looked up here, where another file can have the same one.
        !workspace
          ? 'gone'
          : workspace.remote
            ? 'remote'
            : { id, name: basename(workspace.path) || workspace.path, root: workspace.path }
      )
    known.set(id, answer)
    return answer
  }
}

/** A disk that never answers holds up only its own references, and those count as offline. */
async function inspectAll(
  port: FileReferencesPort,
  project: Project,
  references: FileReference[]
): Promise<Inspected[]> {
  const workspaces = localWorkspaces(port)
  const deadline = Date.now() + INSPECT_DEADLINE_MS
  const signal = AbortSignal.timeout(INSPECT_DEADLINE_MS)
  return Promise.all(
    references.map(async (reference) => {
      const found = await beforeDeadline(
        inspect(port, project, reference, workspaces, signal).catch(() => null),
        deadline - Date.now()
      )
      return found ?? { result: { state: 'offline' as const } }
    })
  )
}

async function inspect(
  port: FileReferencesPort,
  project: Project,
  reference: FileReference,
  workspaces: LocalWorkspaces,
  signal: AbortSignal
): Promise<Inspected> {
  const { place } = reference
  switch (place.kind) {
    case 'external': {
      const chosen = await port.handles.resolve(project, place.handle)
      return chosen
        ? settle(reference, await locateExternal(chosen))
        : { result: { state: 'missing' } }
    }
    case 'workspace': {
      if (!project.workspaceIds.includes(place.workspaceId)) {
        return { result: { state: 'missing', reason: 'workspace' } }
      }
      const workspace = await workspaces(place.workspaceId)
      return inspectIn(workspace, place.path, reference, signal)
    }
    case 'project': {
      const checkouts = await Promise.all(
        project.workspaceIds.map(async (id) =>
          inspectIn(await workspaces(id), place.path, reference, signal)
        )
      )
      return choose(checkouts)
    }
  }
}

async function inspectIn(
  workspace: Workspace | 'gone' | 'remote',
  path: string,
  reference: FileReference,
  signal: AbortSignal
): Promise<Inspected> {
  if (workspace === 'gone') {
    return { result: { state: 'missing', reason: 'workspace' } }
  }
  if (workspace === 'remote') {
    return { result: { state: 'unsupported', reason: 'remote' } }
  }
  const located = await locateInWorkspace(workspace.root, path)
  const inspected = settle(reference, located, workspace)
  const { lines } = reference
  if (!lines || !inspected.at || inspected.result.item !== 'file') {
    return inspected
  }
  const now = await linesAt(workspace.root, inspected.at.path, lines, signal)
  if ('refusal' in now) {
    return { result: now.refusal }
  }
  const same = now.lines && (lines.digest === undefined || lines.digest === now.lines.digest)
  return {
    ...inspected,
    result: {
      ...inspected.result,
      ...(same ? {} : { state: 'changed' as const, reason: 'lines' as const }),
      ...(now.lines ? { lines: now.lines } : {})
    }
  }
}

function settle(reference: FileReference, located: Located, workspace?: Workspace): Inspected {
  if ('refusal' in located) {
    return { result: located.refusal }
  }
  const { item, path, realPath } = located.found
  const named = workspace ? [{ workspaceId: workspace.id, name: workspace.name }] : undefined
  const result = { item, ...(named ? { workspaces: named } : {}) }
  // Lines only make sense in a file, so a folder found there took its place.
  const expected = reference.lines ? 'file' : reference.item
  return expected !== undefined && expected !== item
    ? { result: { state: 'changed', reason: 'replaced', ...result } }
    : {
        result: { state: 'available', ...result },
        at: workspace
          ? { workspaceId: workspace.id, path, absolutePath: join(workspace.root, path) }
          : { path, absolutePath: realPath }
      }
}

/** One answer for a path that any checkout of the project can hold. */
function choose(checkouts: Inspected[]): Inspected {
  const present = checkouts.filter(({ at }) => at)
  if (present.length === 1) {
    return present[0]!
  }
  if (present.length > 1) {
    const workspaces = present.flatMap(({ result }) => result.workspaces ?? [])
    const item = present[0]!.result.item
    return {
      result: {
        state: 'ambiguous',
        workspaces: workspaces.slice(0, FILE_REFERENCE_LIMITS.workspaces),
        ...(present.every(({ result }) => result.item === item) ? { item } : {})
      }
    }
  }
  for (const state of ['changed', 'offline', 'unsupported'] as const) {
    const found = checkouts.find(({ result }) => result.state === state)
    if (found) {
      return found
    }
  }
  return { result: { state: 'missing' } }
}

/** Prefers the innermost workspace of the project. Anywhere else is outside it. */
async function placeOf(
  port: FileReferencesPort,
  project: Project,
  chosen: string
): Promise<FileReferencePickResult> {
  const file = await externalFileAt(chosen)
  if (!file) {
    return { status: 'unavailable' }
  }
  const workspaces = localWorkspaces(port)
  let inner: { workspace: Workspace; path: string; depth: number } | undefined
  for (const id of project.workspaceIds) {
    const workspace = await workspaces(id)
    if (workspace === 'gone' || workspace === 'remote') {
      continue
    }
    const root = await externalFileAt(workspace.root).catch(() => null)
    if (!root) {
      continue
    }
    const path = relative(root.path, file.path) || '.'
    const located = await locateInWorkspace(root.path, path)
    if ('found' in located && located.found.realPath === file.path) {
      const depth = root.path.length
      if (!inner || depth > inner.depth) {
        inner = { workspace, path: located.found.path, depth }
      }
    }
  }
  if (inner) {
    const { workspace, path } = inner
    return {
      status: 'picked',
      item: file.item,
      name: workspace.name,
      place: { kind: 'workspace', workspaceId: workspace.id, path }
    }
  }
  return {
    status: 'picked',
    item: file.item,
    name: basename(file.path) || file.path,
    place: { kind: 'external', handle: await port.handles.issue(project, file) }
  }
}
