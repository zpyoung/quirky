import { randomUUID } from 'node:crypto'
import {
  CAPTURE_DRAFT_VERSION,
  captureConfirmParams,
  captureConfirmResult,
  captureDraft,
  captureExcerpt,
  captureHoldsCredential,
  captureOffer,
  captureOpenParams,
  captureOpenResult,
  capturePageAddress,
  captureReadParams,
  captureReadResult,
  captureTitle,
  isCaptureRoute,
  panelCaptureOffer,
  type CaptureConfirmResult,
  type CaptureDraft,
  type CaptureOffer,
  type CaptureOpenResult,
  type CaptureOrigin,
  type CaptureWindowTarget,
  type ChatPart
} from '../../shared/plugins/capture-draft'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import {
  holdsProjectGrant,
  type ProjectGrantsSource,
  type ProjectIdentities
} from './plugin-project-scopes'
import { ProjectSourceAccess } from './plugin-project-source-access'
import type { SealedHandles } from './sealed-handle'

/** A review the user walked away from stops being savable. */
const REVIEW_MS = 60 * 60_000

export type CaptureMethod = 'captures.read' | 'captures.confirm' | 'captures.open'

export type CaptureTarget = CaptureWindowTarget | Extract<CaptureOrigin, { kind: 'artifact' }>

export type CapturesPort = {
  handles: SealedHandles<CaptureOrigin>
  /** The workspace a chat is in now, or null when that chat, or the part asked about, is gone. */
  chatWorkspace: (sessionId: string, part: ChatPart | null) => Promise<string | null>
  artifact: (
    entry: string,
    revision: string
  ) => Promise<{ state: 'available'; expiresAt: number | null } | { state: 'changed' | 'missing' }>
  /** False when no window can show it. */
  show: (target: CaptureTarget) => Promise<boolean>
}

type CaptureDeps = {
  port?: CapturesPort
  catalog?: () => Promise<ProjectIdentities>
  projectGrants?: ProjectGrantsSource
  now?: () => number
}
type Pending = {
  pluginKey: string
  draft: CaptureDraft
  origin: CaptureOrigin | null
  expires: number
}
const unchecked = () => {}

/**
 * Holds the one thing the user chose to save until they confirm or close its review. It lives in
 * memory only, so a cancelled review leaves nothing behind.
 */
export class PluginCaptures {
  private readonly access: ProjectSourceAccess
  private readonly now: () => number
  private pending: Pending | null = null

  constructor(private readonly deps: CaptureDeps = {}) {
    this.now = deps.now ?? Date.now
    this.access = new ProjectSourceAccess('captures', deps.catalog, deps.projectGrants, (plugin) =>
      this.revokePlugin(plugin.pluginKey)
    )
  }

  /** Only for the app's own window, after the user picked something there. */
  async offer(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    approved: (pluginKey: string) => ValidDiscoveredPlugin | null
  ): Promise<{ captureId: string }> {
    const port = this.requirePort()
    const offer = captureOffer.parse(input)
    const { workspaceId, source } = offer
    const shownIn = workspaceId ? await this.access.projectOf(plugin, workspaceId, unchecked) : null
    const suggested = {
      excerpt: captureExcerpt(offer.text),
      suggestedProjectKey: shownIn
    }
    switch (source.kind) {
      case 'page': {
        const url = capturePageAddress(source.url)
        if (!url) {
          throw new Error('unsupported_address')
        }
        return this.hold(plugin, null, {
          ...suggested,
          projectKey: null,
          title: captureTitle(offer.title, new URL(url).host),
          source: { kind: 'page', url }
        })
      }
      case 'artifact': {
        const { entry, revision } = source
        const found = await port.artifact(entry, revision)
        if (found.state !== 'available') {
          throw new Error('source_unavailable')
        }
        return this.hold(
          plugin,
          { kind: 'artifact', entry, revision },
          {
            ...suggested,
            projectKey: null,
            title: captureTitle(offer.title, entry),
            source: { kind: 'artifact', expiresAt: found.expiresAt }
          }
        )
      }
      case 'chat': {
        const { sessionId, part } = source
        const chatWorkspace = await port.chatWorkspace(sessionId, part)
        const projectKey =
          chatWorkspace && (await this.access.projectOf(plugin, chatWorkspace, unchecked))
        if (!projectKey) {
          throw new Error('source_unavailable')
        }
        return this.hold(
          plugin,
          { kind: 'chat', sessionId, part },
          { ...fixedTo(projectKey, offer, 'Chat'), source: { kind: 'chat' } }
        )
      }
      case 'terminal': {
        // The others can still be saved without their text.
        if (captureHoldsCredential(offer.text)) {
          throw new Error('credentials_refused')
        }
        if (!shownIn || !suggested.excerpt) {
          throw new Error('source_unavailable')
        }
        return this.hold(plugin, null, {
          ...fixedTo(shownIn, offer, 'Terminal'),
          source: { kind: 'terminal' }
        })
      }
      case 'record': {
        const { pluginKey, type, id, revision } = source
        const provider = approved(pluginKey)
        if (!shownIn || !provider) {
          throw new Error('source_unavailable')
        }
        return this.offerRecord(plugin, provider, {
          projectKey: shownIn,
          title: offer.title,
          record: { type, id, revision }
        })
      }
    }
  }

  /** `provider` is the plugin that owns the record, as the host authenticated it. */
  async offerRecord(
    plugin: ValidDiscoveredPlugin,
    provider: ValidDiscoveredPlugin,
    input: unknown
  ): Promise<{ captureId: string }> {
    this.requirePort()
    const { projectKey, title, record } = panelCaptureOffer.parse(input)
    await this.access.workspaceIds(plugin, projectKey, unchecked)
    // Last, because either grant can be withdrawn while the catalog is read.
    if (
      !reviewsRecordsOf(plugin, provider) ||
      !holdsProjectGrant(provider, projectKey, this.deps.projectGrants)
    ) {
      throw new Error('scope_denied')
    }
    return this.hold(plugin, null, {
      ...fixedTo(projectKey, { title }, record.id),
      source: { kind: 'record', pluginKey: provider.pluginKey, ...record }
    })
  }

  discard(captureId: string): void {
    if (this.pending?.draft.captureId === captureId) {
      this.pending = null
    }
  }

  revokePlugin(pluginKey: string): void {
    if (this.pending?.pluginKey === pluginKey) {
      this.pending = null
    }
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: CaptureMethod,
    input: unknown,
    check: () => void
  ) {
    const port = this.requirePort()
    switch (method) {
      case 'captures.read': {
        const { projectKey, captureId } = captureReadParams.parse(input)
        await this.access.workspaceIds(plugin, projectKey, check)
        const held = this.held(plugin, captureId)
        return captureReadResult.parse(
          held ? { status: 'ready', draft: held.draft } : { status: 'gone' }
        )
      }
      case 'captures.confirm': {
        const { projectKey, captureId } = captureConfirmParams.parse(input)
        await this.access.workspaceIds(plugin, projectKey, check)
        const result = await this.confirm(plugin, port, projectKey, captureId, check)
        // Reading the source takes time, in which the project can be taken away.
        await this.access.workspaceIds(plugin, projectKey, check)
        return captureConfirmResult.parse(result)
      }
      case 'captures.open':
        return captureOpenResult.parse({ result: await this.open(plugin, port, input, check) })
    }
  }

  private requirePort(): CapturesPort {
    if (!this.deps.port) {
      throw new Error('unsupported_contract')
    }
    return this.deps.port
  }

  private hold(
    { pluginKey }: ValidDiscoveredPlugin,
    origin: CaptureOrigin | null,
    chosen: Omit<CaptureDraft, 'version' | 'captureId'>
  ): { captureId: string } {
    const captureId = randomUUID()
    this.pending = {
      pluginKey,
      origin,
      draft: captureDraft.parse({ version: CAPTURE_DRAFT_VERSION, captureId, ...chosen }),
      expires: this.now() + REVIEW_MS
    }
    return { captureId }
  }

  private held({ pluginKey }: ValidDiscoveredPlugin, captureId: string): Pending | null {
    const { pending } = this
    if (pending && pending.expires <= this.now()) {
      this.pending = null
      return null
    }
    return pending?.pluginKey === pluginKey && pending.draft.captureId === captureId
      ? pending
      : null
  }

  private async confirm(
    plugin: ValidDiscoveredPlugin,
    port: CapturesPort,
    projectKey: string,
    captureId: string,
    check: () => void
  ): Promise<CaptureConfirmResult> {
    const held = this.held(plugin, captureId)
    if (!held) {
      return { status: 'gone' }
    }
    const { draft, origin } = held
    if (draft.projectKey !== null && draft.projectKey !== projectKey) {
      return { status: 'other_project' }
    }
    if (!origin) {
      return { status: 'ready', draft, handle: null }
    }
    if (origin.kind === 'chat') {
      const workspaceId = await port.chatWorkspace(origin.sessionId, origin.part)
      const owner = workspaceId && (await this.access.projectOf(plugin, workspaceId, check))
      if (owner !== projectKey) {
        return { status: 'source_missing' }
      }
    } else {
      const { state } = await port.artifact(origin.entry, origin.revision)
      if (state !== 'available') {
        return { status: state === 'changed' ? 'source_changed' : 'source_missing' }
      }
    }
    const handle = await port.handles.issue({ pluginKey: plugin.pluginKey, projectKey }, origin)
    // It can have been closed or replaced meanwhile, and only what is on screen may be saved.
    return this.held(plugin, captureId) === held
      ? { status: 'ready', draft, handle }
      : { status: 'gone' }
  }

  private async open(
    plugin: ValidDiscoveredPlugin,
    port: CapturesPort,
    input: unknown,
    check: () => void
  ): Promise<CaptureOpenResult> {
    const { projectKey, source } = captureOpenParams.parse(input)
    await this.access.workspaceIds(plugin, projectKey, check)
    const show = async (target: CaptureTarget) => {
      await this.access.workspaceIds(plugin, projectKey, check)
      return (await port.show(target)) ? 'opened' : 'unavailable'
    }
    if (source.kind === 'record') {
      if (!requestsRecordsOf(plugin, source.pluginKey)) {
        throw new Error('scope_denied')
      }
      return show({ ...source, projectKey })
    }
    const origin = await port.handles.resolve(
      { pluginKey: plugin.pluginKey, projectKey },
      source.handle
    )
    if (!origin) {
      return 'missing'
    }
    if (origin.kind === 'artifact') {
      const { state } = await port.artifact(origin.entry, origin.revision)
      return state === 'available' ? show(origin) : state
    }
    // A workflow clears its cards when it ends, and the chat still holds the discussion.
    const part = origin.part.kind === 'card' ? null : origin.part
    const workspaceId = await port.chatWorkspace(origin.sessionId, part)
    if (!workspaceId || (await this.access.projectOf(plugin, workspaceId, check)) !== projectKey) {
      return 'missing'
    }
    return show({ ...origin, workspaceId })
  }
}

const fixedTo = (
  projectKey: string,
  { title, text }: Pick<CaptureOffer, 'title' | 'text'>,
  fallback: string
) => ({
  projectKey,
  suggestedProjectKey: projectKey,
  title: captureTitle(title, fallback),
  excerpt: captureExcerpt(text)
})

const requestsRecordsOf = ({ manifest }: ValidDiscoveredPlugin, pluginKey: string): boolean =>
  !!manifest.contributes.requests?.some(
    (route) => route.pluginKey === pluginKey && isCaptureRoute(route)
  )

/** Both sides declare the route, so neither can pull the other's records in by itself. */
function reviewsRecordsOf(plugin: ValidDiscoveredPlugin, provider: ValidDiscoveredPlugin): boolean {
  return (
    requestsRecordsOf(plugin, provider.pluginKey) &&
    !!provider.manifest.contributes.provides?.some(
      (route) => isCaptureRoute(route) && route.consumers.includes(plugin.pluginKey)
    )
  )
}
