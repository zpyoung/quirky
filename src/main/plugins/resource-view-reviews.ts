import { createHmac, randomBytes } from 'node:crypto'
import type { ResourceViewSourceReading } from '../../packages/plugin-sdk/resource-views'
import type {
  OpenedResourceView,
  ResourceViewChangeAnswer,
  ResourceViewDecisionAnswer,
  ResourceViewEntry,
  ResourceViewListAnswer,
  ResourceViewOpenAnswer
} from '../../shared/plugins/resource-view-review'
import type {
  PluginResourceViewChange,
  PluginResourceViewDecision
} from '../../shared/rpc-contract/plugins-params'
import { deviceMayRead, type PairedDevice } from './paired-live-resource-streams'
import { projectOfTarget, type ProjectTarget } from './plugin-project-scopes'
import type { ResourceViewPorts } from './plugin-resource-views'
import type { ResourceViewDraft, ResourceViewDrafts } from './resource-view-drafts'
import {
  bindResourceView,
  readResourceView,
  resourceViewRights,
  type BoundResourceViewSource,
  type ResourceViewContent
} from './resource-view-reading'
import {
  currentRevision,
  RESOURCE_VIEW_STORE_LIMITS,
  resourceViewFailure,
  type ResourceViewStore,
  type StoredResourceView
} from './resource-view-store'

/** The owner, at this computer or on a device that they paired. An agent is never one. */
export type ResourceViewOwner = { kind: 'desktop' } | { kind: 'paired'; device: PairedDevice }

const REFUSALS = [
  'gone',
  'stale_review',
  'not_permitted',
  'too_many_views',
  'changed',
  'storage_unavailable'
] as const
type Refusal = (typeof REFUSALS)[number]

/** Settles a refusal that was thrown inside a change, which then wrote nothing. */
function refusalOf<Allowed extends Refusal>(
  error: unknown,
  allowed: readonly Allowed[]
): { status: 'refused'; reason: Allowed } {
  const reason = allowed.find((name) => error instanceof Error && error.message === name)
  if (!reason) {
    throw error
  }
  return { status: 'refused', reason }
}

const isComplete = (bound: readonly BoundResourceViewSource[]) =>
  bound.length > 0 && bound.every(({ reason, withheld }) => !reason && withheld.length === 0)

/** The only way to save, change or remove a view. */
export class ResourceViewReviews {
  /** New for each run of the host, so no review outlives it. */
  private readonly signingKey = randomBytes(32)

  constructor(
    private readonly store: ResourceViewStore,
    private readonly drafts: ResourceViewDrafts,
    private readonly ports: ResourceViewPorts
  ) {}

  async list(owner: ResourceViewOwner, target: ProjectTarget): Promise<ResourceViewListAnswer> {
    const projectKey = await this.projectOf(target)
    const saved = await this.store.list(projectKey).catch(resourceViewFailure)
    if ('status' in saved) {
      return saved
    }
    const waiting = new Map(this.drafts.of(projectKey).map((draft) => [draft.viewId, draft]))
    const isSaved = new Set(saved.map(({ viewId }) => viewId))
    const entries: ResourceViewEntry[] = [
      ...[...waiting.values()]
        .filter(({ viewId }) => !isSaved.has(viewId))
        .map(({ viewId, pluginKey, content }) => ({
          viewId,
          pluginKey,
          pluginName: this.nameOf(pluginKey),
          title: content.definition.title,
          revision: null,
          savedAt: null,
          isWaiting: true,
          earlier: []
        })),
      ...saved.map((view) => {
        const { viewId, pluginKey, revisions } = view
        const { revision, savedAt, definition } = currentRevision(view)
        return {
          viewId,
          pluginKey,
          pluginName: this.nameOf(pluginKey),
          title: definition.title,
          revision,
          savedAt,
          isWaiting: waiting.has(viewId),
          earlier: revisions
            .slice(0, -1)
            .map((earlier) => ({
              revision: earlier.revision,
              savedAt: earlier.savedAt,
              title: earlier.definition.title
            }))
            .toReversed()
        }
      })
    ]
    return {
      projectKey,
      views: entries.filter(({ pluginKey }) => this.mayReview(owner, pluginKey, projectKey))
    }
  }

  /** Opens the waiting proposal, or the saved view. Both are read under the rights of right now. */
  async open(
    owner: ResourceViewOwner,
    target: ProjectTarget,
    { viewId, proposal }: { viewId: string; proposal: boolean }
  ): Promise<ResourceViewOpenAnswer> {
    const projectKey = await this.projectOf(target)
    const held = proposal
      ? this.drafts.find(projectKey, viewId)
      : await this.store.find(projectKey, viewId).catch(resourceViewFailure)
    if (held && 'status' in held) {
      return held
    }
    if (!held || !this.mayReview(owner, held.pluginKey, projectKey)) {
      return { status: 'unavailable', reason: 'missing' }
    }
    const { pluginKey } = held
    const draft = 'nonce' in held ? held : null
    const saved = 'nonce' in held ? null : currentRevision(held)
    const content = draft?.content ?? saved
    if (!content) {
      return { status: 'unavailable', reason: 'missing' }
    }
    const isSample = draft?.isSample ?? false
    const read = await this.read(owner, { pluginKey, projectKey, content, isSample })
    const isCurrent = draft
      ? this.drafts.isCurrent(draft)
      : (await this.revisionOf(projectKey, viewId)) === saved?.revision
    if (!isCurrent || !this.mayReview(owner, pluginKey, projectKey)) {
      return { status: 'unavailable', reason: 'missing' }
    }
    const opened: Omit<OpenedResourceView, 'review'> = {
      status: 'open',
      viewId,
      revision: saved?.revision ?? null,
      definition: content.definition,
      isSample,
      sources: read.sources,
      pluginKey,
      pluginName: this.nameOf(pluginKey)
    }
    return {
      ...opened,
      review: draft && {
        token: this.tokenOf(owner, draft, read.bound),
        canSave: isComplete(read.bound),
        revises: draft.baseRevision,
        expiresAt: draft.expiresAt
      }
    }
  }

  async decide(
    owner: ResourceViewOwner,
    target: ProjectTarget,
    { viewId, token, decision }: Pick<PluginResourceViewDecision, 'viewId' | 'token' | 'decision'>
  ): Promise<ResourceViewDecisionAnswer> {
    const projectKey = await this.projectOf(target)
    const draft = this.drafts.find(projectKey, viewId)
    if (!draft || !this.mayReview(owner, draft.pluginKey, projectKey)) {
      return { status: 'refused', reason: 'gone' }
    }
    const { pluginKey, content } = draft
    if (!token.startsWith(`${draft.nonce}.`)) {
      return { status: 'refused', reason: 'stale_review' }
    }
    if (decision === 'decline') {
      this.drafts.drop(draft)
      this.record(owner, 'resourceViews.decline', pluginKey, viewId)
      return { status: 'declined' }
    }
    let revision = 0
    try {
      await this.store.change({ viewId, projectKey }, (view) => {
        // Checked where the change is made, since the wait for it is time for anything to change.
        const bound = this.bind(owner, draft)
        const isCurrent = view ? currentRevision(view).revision : null
        if (
          !this.drafts.isCurrent(draft) ||
          !this.mayReview(owner, pluginKey, projectKey) ||
          token !== this.tokenOf(owner, draft, bound) ||
          isCurrent !== draft.baseRevision
        ) {
          throw new Error('stale_review')
        }
        if (!isComplete(bound)) {
          throw new Error('not_permitted')
        }
        revision = (isCurrent ?? 0) + 1
        return withRevision(view ?? { viewId, pluginKey, projectKey, revisions: [] }, {
          ...content,
          revision
        })
      })
    } catch (error) {
      return refusalOf(error, [
        'stale_review',
        'not_permitted',
        'too_many_views',
        'storage_unavailable'
      ])
    }
    this.drafts.settle(draft)
    this.record(owner, 'resourceViews.save', pluginKey, viewId, revision)
    return { status: 'saved', revision }
  }

  /** Removes a saved view, or makes an earlier approved revision the newest one again. */
  async change(
    owner: ResourceViewOwner,
    target: ProjectTarget,
    { viewId, revision, restore }: Pick<PluginResourceViewChange, 'viewId' | 'revision' | 'restore'>
  ): Promise<ResourceViewChangeAnswer> {
    const projectKey = await this.projectOf(target)
    const held = await this.store.find(projectKey, viewId).catch(() => null)
    if (held === null) {
      return { status: 'refused', reason: 'storage_unavailable' }
    }
    if (!held || !this.mayReview(owner, held.pluginKey, projectKey)) {
      return { status: 'refused', reason: 'gone' }
    }
    const { pluginKey } = held
    let next: StoredResourceView | null
    try {
      next = await this.store.change({ viewId, projectKey }, (view) => {
        if (!view || !this.mayReview(owner, pluginKey, projectKey)) {
          throw new Error('gone')
        }
        const earlier = view.revisions.find((candidate) => candidate.revision === restore)
        if (currentRevision(view).revision !== revision || (restore !== undefined && !earlier)) {
          throw new Error('changed')
        }
        return earlier ? withRevision(view, { ...earlier, revision: revision + 1 }) : null
      })
    } catch (error) {
      return refusalOf(error, ['gone', 'changed', 'storage_unavailable'])
    }
    if (next) {
      this.record(owner, 'resourceViews.restore', pluginKey, viewId, revision + 1)
      return { status: 'restored', revision: revision + 1 }
    }
    this.drafts.drop(this.drafts.find(projectKey, viewId))
    this.record(owner, 'resourceViews.remove', pluginKey, viewId)
    return { status: 'removed' }
  }

  private async projectOf(target: ProjectTarget): Promise<string> {
    const projectKey = await projectOfTarget(target, this.ports.projects)
    if (!projectKey) {
      throw new Error('scope_denied')
    }
    return projectKey
  }

  private async revisionOf(projectKey: string, viewId: string): Promise<number | undefined> {
    const view = await this.store.find(projectKey, viewId)
    return view && currentRevision(view).revision
  }

  /** A device sees a view only through a plugin that the owner gave it for this project. */
  private mayReview(owner: ResourceViewOwner, pluginKey: string, projectKey: string): boolean {
    return owner.kind === 'desktop' || deviceMayRead(owner.device, pluginKey, projectKey)
  }

  private nameOf(pluginKey: string): string {
    return this.ports.find(pluginKey)?.manifest.name ?? pluginKey
  }

  private bind(
    owner: ResourceViewOwner,
    { pluginKey, projectKey, content }: ViewOfPlugin
  ): BoundResourceViewSource[] {
    const plugin = this.ports.find(pluginKey)
    return plugin
      ? bindResourceView(
          content,
          { projectKey, plugins: [plugin], isPaired: owner.kind === 'paired' },
          this.ports
        )
      : []
  }

  private async read(
    owner: ResourceViewOwner,
    { pluginKey, projectKey, content, isSample }: ViewOfPlugin & { isSample: boolean }
  ): Promise<{ sources: ResourceViewSourceReading[]; bound: BoundResourceViewSource[] }> {
    const plugin = this.ports.find(pluginKey)
    if (!plugin) {
      const sources = content.definition.sources.map((source) => ({
        ...source,
        state: 'unavailable' as const,
        reason: 'not_enabled' as const,
        observedAt: null,
        fields: [],
        withheld: [],
        records: []
      }))
      return { sources, bound: [] }
    }
    return readResourceView(
      content,
      { projectKey, plugins: [plugin], isPaired: owner.kind === 'paired' },
      this.ports,
      {
        check: () => {
          if (!this.mayReview(owner, pluginKey, projectKey)) {
            throw new Error('scope_denied')
          }
        },
        isSample
      }
    )
  }

  private tokenOf(
    owner: ResourceViewOwner,
    { nonce, viewId, projectKey, content, baseRevision }: ResourceViewDraft,
    bound: readonly BoundResourceViewSource[]
  ): string {
    const reviewer =
      owner.kind === 'desktop' ? null : [owner.device.deviceId, owner.device.credentialRevision]
    const terms = [reviewer, viewId, projectKey, content, baseRevision, resourceViewRights(bound)]
    const digest = createHmac('sha256', this.signingKey).update(JSON.stringify(terms))
    return `${nonce}.${digest.digest('base64url')}`
  }

  /** Holds no title, project or content. A decision never waits for the log or fails with it. */
  private record(
    owner: ResourceViewOwner,
    method: string,
    pluginKey: string,
    viewId: string,
    revision?: number
  ): void {
    const parts = [
      `by=${owner.kind}`,
      `view=${viewId}`,
      ...(revision ? [`revision=${revision}`] : [])
    ]
    this.ports.audit
      ?.record({
        ts: Date.now(),
        actor: `plugin:${pluginKey}`,
        method,
        summary: parts.join(' '),
        outcome: 'ok'
      })
      .catch(() => {
        console.warn('[resource-view-reviews] could not write the audit log')
      })
  }
}

type ViewOfPlugin = { pluginKey: string; projectKey: string; content: ResourceViewContent }

function withRevision(
  view: StoredResourceView,
  { definition, addresses, revision }: ResourceViewContent & { revision: number }
): StoredResourceView {
  const saved = { revision, savedAt: Date.now(), definition, addresses: { ...addresses } }
  return {
    ...view,
    revisions: [...view.revisions, saved].slice(-RESOURCE_VIEW_STORE_LIMITS.revisions)
  }
}
