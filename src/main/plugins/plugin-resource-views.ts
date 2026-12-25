import { randomBytes } from 'node:crypto'
import type {
  ResourceViewPreviewResult,
  ResourceViewReading,
  ResourceViewUnavailable
} from '../../packages/plugin-sdk/resource-views'
import type { PluginInvocation } from '../../shared/plugins/plugin-host-protocol'
import {
  readResourceViewDefinition,
  type ResourceViewProblem
} from '../../shared/plugins/resource-view-definition'
import {
  RESOURCE_VIEW_LIST,
  resourceViewListParams,
  resourceViewOpenParams,
  resourceViewPreviewParams,
  type ResourceViewListResult
} from '../../shared/plugins/resource-views'
import type { LiveResourcePorts } from './live-resource-grants'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  holdsProjectGrant,
  projectOfWorkspace,
  type ProjectIdentities
} from './plugin-project-scopes'
import type { AgentChat, RequestScope } from './plugin-requests'
import { CATALOG_CALLERS, type CatalogAudit } from './plugin-resource-catalog'
import { ResourceCatalogAttempts } from './resource-catalog-attempts'
import { ResourceViewDrafts, type ResourceViewCard } from './resource-view-drafts'
import {
  bindResourceView,
  readResourceView,
  type BoundResourceViewSource,
  type ResourceViewContent
} from './resource-view-reading'
import { ResourceViewReviews } from './resource-view-reviews'
import { currentRevision, ResourceViewStore } from './resource-view-store'

/** Puts a preview into the chat of the agent that asked. Null when that chat can't take it. */
export type PublishResourceViewCard = (
  chat: AgentChat,
  preview: { projectKey: string; viewId: string; content: ResourceViewContent }
) => Promise<ResourceViewCard | null>

export type ResourceViewPorts = LiveResourcePorts & {
  projects?: () => Promise<ProjectIdentities>
  audit?: CatalogAudit
  publishCard?: PublishResourceViewCard
}

export function resourceViewFailure(error: unknown): ResourceViewUnavailable {
  if (error instanceof Error && error.message === 'storage_unavailable') {
    return { status: 'unavailable', reason: 'storage_unavailable' }
  }
  throw error
}

/** What an agent may not use, in its own words. It never says whether anything else exists. */
function bindingProblems(bound: readonly BoundResourceViewSource[]): ResourceViewProblem[] {
  return bound.flatMap(({ source, withheld, grants }, index) => {
    const path = `sources.${index}`
    const [grant] = grants
    const declared = grant?.provider.manifest.contributes.liveResources?.find(
      ({ type }) => type === source.type
    )?.catalog
    if (!grant || !declared || (declared.key.only && !declared.key.only.includes(source.key))) {
      return [{ path, message: 'is not a resource that this task may use' }]
    }
    return withheld.map((field) => ({ path, message: `has no field ${field} for this task` }))
  })
}

/**
 * Read-only views that agents compose from live resources. An agent can only propose one: saving,
 * changing and removing belong to `reviews`, which no plugin can call.
 */
export class PluginResourceViews {
  private readonly attempts = new ResourceCatalogAttempts()
  private readonly drafts = new ResourceViewDrafts()
  private readonly store: ResourceViewStore
  readonly reviews: ResourceViewReviews

  constructor(
    directory: string,
    private readonly ports: ResourceViewPorts
  ) {
    this.store = new ResourceViewStore(directory)
    this.reviews = new ResourceViewReviews(this.store, this.drafts, ports)
  }

  dispatch(
    plugin: ValidDiscoveredPlugin,
    method: string,
    input: unknown,
    scope: RequestScope
  ): Promise<unknown> {
    switch (method) {
      case 'resourceViews.preview':
        return this.preview(plugin, input, scope)
      case RESOURCE_VIEW_LIST:
        return this.list(plugin, input, scope)
      case 'resourceViews.open':
        return this.open(plugin, input, scope)
      default:
        throw new Error('unsupported_contract')
    }
  }

  async forget(pluginKey: string): Promise<void> {
    this.drafts.dropPlugin(pluginKey)
    await this.store.forget(pluginKey)
  }

  private authorize(
    plugin: ValidDiscoveredPlugin,
    projectKey: string,
    { check, caller }: RequestScope,
    kinds: readonly PluginInvocation['kind'][]
  ): PluginInvocation {
    check()
    if (
      !caller ||
      !kinds.includes(caller.kind) ||
      !caller.projectKeys.includes(projectKey) ||
      plugin.manifest.requires?.resourceViews !== 1 ||
      !this.ports.approved(plugin) ||
      !holdsProjectGrant(plugin, projectKey, this.ports.projectGrants)
    ) {
      throw new Error('scope_denied')
    }
    return caller
  }

  private async preview(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    scope: RequestScope
  ): Promise<ResourceViewPreviewResult> {
    const { projectKey, definition: raw, revises, sample } = resourceViewPreviewParams.parse(input)
    const caller = this.authorize(plugin, projectKey, scope, CATALOG_CALLERS)
    const { pluginKey } = plugin
    const principal = JSON.stringify([
      pluginKey,
      caller.kind,
      caller.subject,
      caller.source?.session
    ])
    const wait = this.attempts.admit(principal)
    if (wait) {
      return { status: 'unavailable', reason: 'rate_limited', retryAfterMs: wait.retryAfterMs }
    }
    const refuse = (problems: ResourceViewProblem[]): ResourceViewPreviewResult => {
      this.attempts.refuse(principal)
      return { status: 'refused', problems }
    }
    const read = readResourceViewDefinition(raw)
    if (!read.ok) {
      return refuse(read.problems)
    }
    const { definition } = read
    let baseRevision: number | null = null
    if (revises !== undefined) {
      const waiting = this.drafts.find(projectKey, revises)
      const saved = await this.store.find(projectKey, revises).catch(resourceViewFailure)
      scope.check()
      if (saved && 'status' in saved) {
        return { status: 'unavailable', reason: saved.reason }
      }
      if ((saved ?? waiting)?.pluginKey !== pluginKey) {
        return { status: 'unavailable', reason: 'missing' }
      }
      baseRevision = saved ? currentRevision(saved).revision : null
    }
    const bound = bindResourceView(
      { definition, addresses: {} },
      { projectKey, plugins: [plugin], isPaired: caller.kind === 'paired-device' },
      this.ports
    )
    const problems = bindingProblems(bound)
    if (problems.length > 0) {
      return refuse(problems.slice(0, 12))
    }
    const content = {
      definition,
      addresses: Object.fromEntries(
        bound.flatMap(({ source, grants: [grant] }) => (grant ? [[source.id, grant.address]] : []))
      )
    }
    const draft = this.drafts.propose({
      viewId: revises ?? `view_${randomBytes(12).toString('hex')}`,
      pluginKey,
      projectKey,
      content,
      isSample: sample,
      baseRevision
    })
    const { viewId, expiresAt } = draft
    const card = await this.publish(scope.chat, { projectKey, viewId, content })
    if (this.drafts.isCurrent(draft)) {
      draft.card = card
    } else {
      void card?.close()
    }
    return { status: 'previewed', viewId, inChat: card !== null, expiresAt }
  }

  /** The owner still finds the preview under Saved views when its chat can't show it. */
  private async publish(
    chat: AgentChat | undefined,
    preview: Parameters<PublishResourceViewCard>[1]
  ): Promise<ResourceViewCard | null> {
    const { publishCard, projects } = this.ports
    if (!chat || !publishCard || !projects) {
      return null
    }
    try {
      const owner = projectOfWorkspace(chat.workspaceId, await projects())
      return owner === preview.projectKey ? await publishCard(chat, preview) : null
    } catch {
      return null
    }
  }

  private async list(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    scope: RequestScope
  ): Promise<ResourceViewListResult> {
    const { projectKey } = resourceViewListParams.parse(input)
    this.authorize(plugin, projectKey, scope, [...CATALOG_CALLERS, 'plugin'])
    const views = await this.store.list(projectKey).catch(resourceViewFailure)
    scope.check()
    if ('status' in views) {
      return views
    }
    return {
      status: 'listed',
      views: views.flatMap((view) => {
        const { revision, savedAt, definition } = currentRevision(view)
        const { viewId, pluginKey } = view
        return pluginKey === plugin.pluginKey
          ? [{ viewId, revision, title: definition.title, savedAt }]
          : []
      })
    }
  }

  private async open(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    scope: RequestScope
  ): Promise<ResourceViewReading | ResourceViewUnavailable> {
    const { projectKey, view: reference } = resourceViewOpenParams.parse(input)
    const caller = this.authorize(plugin, projectKey, scope, CATALOG_CALLERS)
    const missing = { status: 'unavailable', reason: 'missing' } as const
    const owner = this.ports.find(reference.pluginKey)
    const isOwn = reference.pluginKey === plugin.pluginKey
    if (
      !owner ||
      !this.ports.approved(owner) ||
      !holdsProjectGrant(owner, projectKey, this.ports.projectGrants) ||
      !(isOwn || owner.manifest.contributes.resourceViews?.consumers.includes(plugin.pluginKey))
    ) {
      return missing
    }
    const held = async () => {
      const view = await this.store.find(projectKey, reference.viewId)
      return view?.pluginKey === reference.pluginKey ? view : undefined
    }
    try {
      const view = await held()
      if (!view) {
        return missing
      }
      const { revision, ...content } = currentRevision(view)
      const { sources } = await readResourceView(
        content,
        {
          projectKey,
          plugins: isOwn ? [plugin] : [owner, plugin],
          isPaired: caller.kind === 'paired-device'
        },
        this.ports,
        { check: scope.check, isSample: false }
      )
      const after = await held()
      scope.check()
      // Removed or replaced while its sources were read.
      return after && currentRevision(after).revision === revision
        ? {
            status: 'open',
            viewId: view.viewId,
            revision,
            definition: content.definition,
            isSample: false,
            sources
          }
        : missing
    } catch (error) {
      return resourceViewFailure(error)
    }
  }
}
