import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { readResourceAddress } from '../../packages/plugin-sdk/live-resources'
import type { ResourceAddress } from '../../packages/plugin-sdk/live-resources'
import type { ResourceViewUnavailable } from '../../packages/plugin-sdk/resource-views'
import { projectScope } from '../../shared/plugins/project-catalog'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-tab-key'
import { resourceViewDefinition } from '../../shared/plugins/resource-view-definition'
import { workflowKey } from '../../shared/plugins/workflow-key'
import { writePluginFileAtomically } from './plugin-atomic-file-write'

export const RESOURCE_VIEW_STORE_LIMITS = { views: 200, perProject: 50, revisions: 10 } as const

const address = z.unknown().transform((value, ctx): ResourceAddress => {
  const read = readResourceAddress(value)
  if (read.ok) {
    return read.address
  }
  ctx.addIssue({ code: 'custom', message: read.reason })
  return z.NEVER
})
/** Holds what the owner approved and nothing that was read with it. */
const viewRevision = z.strictObject({
  revision: z.number().int().positive(),
  savedAt: z.number(),
  definition: resourceViewDefinition,
  addresses: z.record(z.string(), address)
})
export type ResourceViewRevision = z.infer<typeof viewRevision>

const storedView = z.strictObject({
  viewId: workflowKey,
  pluginKey: z.string().refine(isQualifiedPluginKey),
  projectKey: projectScope,
  /** Oldest first. The last one is current. */
  revisions: z.array(viewRevision).min(1).max(RESOURCE_VIEW_STORE_LIMITS.revisions)
})
export type StoredResourceView = z.infer<typeof storedView>

const storeFile = z.strictObject({
  version: z.literal(1),
  views: z.array(storedView).max(RESOURCE_VIEW_STORE_LIMITS.views)
})

/** Settles an unreadable file as an answer. Anything else is still thrown. */
export function resourceViewFailure(error: unknown): ResourceViewUnavailable {
  if (error instanceof Error && error.message === 'storage_unavailable') {
    return { status: 'unavailable', reason: 'storage_unavailable' }
  }
  throw error
}

export function currentRevision({ revisions }: StoredResourceView): ResourceViewRevision {
  const latest = revisions.at(-1)
  if (!latest) {
    throw new Error('storage_unavailable')
  }
  return latest
}

/** The owner's saved views, in one private file of the profile on the host that has the data. */
export class ResourceViewStore {
  private readonly file: string
  private views: Promise<readonly StoredResourceView[]> | null = null
  private writes: Promise<unknown> = Promise.resolve()

  constructor(private readonly directory: string) {
    this.file = join(directory, 'resource-views.json')
  }

  async list(projectKey: string): Promise<StoredResourceView[]> {
    return (await this.all()).filter((view) => view.projectKey === projectKey)
  }

  async find(projectKey: string, viewId: string): Promise<StoredResourceView | undefined> {
    return (await this.all()).find(
      (view) => view.viewId === viewId && view.projectKey === projectKey
    )
  }

  /**
   * Applies one change to one view and writes it before anyone can see it. `change` gets the view as
   * it is at that moment, and may throw. Null removes it.
   */
  change(
    { viewId, projectKey }: Pick<StoredResourceView, 'viewId' | 'projectKey'>,
    change: (view: StoredResourceView | undefined) => StoredResourceView | null
  ): Promise<StoredResourceView | null> {
    return this.write((views) => {
      const isTarget = (view: StoredResourceView) =>
        view.viewId === viewId && view.projectKey === projectKey
      const held = views.find(isTarget)
      const next = change(held)
      const inProject = views.filter((view) => view.projectKey === projectKey)
      const { views: total, perProject } = RESOURCE_VIEW_STORE_LIMITS
      if (next && !held && (views.length >= total || inProject.length >= perProject)) {
        throw new Error('too_many_views')
      }
      const others = views.filter((view) => !isTarget(view))
      return { result: next, views: next ? [...others, next] : others }
    })
  }

  /** Drops the views of a plugin whose data the owner deleted. */
  async forget(pluginKey: string): Promise<void> {
    if ((await this.all()).some((view) => view.pluginKey === pluginKey)) {
      await this.write((views) => ({
        result: null,
        views: views.filter((view) => view.pluginKey !== pluginKey)
      }))
    }
  }

  private write<Result>(
    change: (views: readonly StoredResourceView[]) => {
      result: Result
      views: StoredResourceView[]
    }
  ): Promise<Result> {
    const run = this.writes.then(async () => {
      const { result, views } = change(await this.all())
      const contents = `${JSON.stringify({ version: 1, views }, null, 2)}\n`
      try {
        await mkdir(this.directory, { recursive: true })
        await writePluginFileAtomically(this.file, contents, { mode: 0o600 })
      } catch {
        // The cause names a path on this host.
        throw new Error('storage_unavailable')
      }
      this.views = Promise.resolve(views)
      return result
    })
    this.writes = run.catch(() => undefined)
    return run
  }

  private all(): Promise<readonly StoredResourceView[]> {
    const views = this.views ?? this.load()
    this.views = views
    views.catch(() => {
      this.views = null
    })
    return views
  }

  /** A file that can't be read is left alone, so nothing overwrites what the owner saved. */
  private async load(): Promise<readonly StoredResourceView[]> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return []
      }
      throw new Error('storage_unavailable')
    }
    try {
      return storeFile.parse(JSON.parse(text)).views
    } catch {
      throw new Error('storage_unavailable')
    }
  }
}
