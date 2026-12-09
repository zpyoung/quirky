import type { Session } from 'electron'
import { CHROME_WEB_STORE_ORIGIN } from '../../../../shared/browser-extensions'
import { compileExtensionUrlPattern, type ExtensionUrlMatch } from '../api-runtime/chromium-pattern'
import { DnrEngine, type DnrEvaluateOptions } from './engine'
import { DnrFrameTracker } from './frame-tracker'
import { DnrExtensionRules } from './extension-rules'
import type { DnrRule } from './rule-compilation/rule-types'
import { DnrMatchHistory } from './matched-rules'
import {
  applyDnrRequestHeaderActions,
  applyDnrResponseHeaderActions
} from './header-actions/header-modification'
import type { DnrRequestAction } from './matching/ruleset-matcher'
import type { DnrRequestInfo, DnrResponseHeaders } from './request-context'
import { createDnrRequestState, type DnrRequestState } from './request-state'

const MAX_PENDING_REQUESTS = 4096
const NETWORK = /^(?:https?|wss?):\/\//i
const STORE_OLD = 'https://chrome.google.com/webstore'
const NETWORK_FILTER = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }

type Request =
  | Electron.OnBeforeRequestListenerDetails
  | Electron.OnBeforeSendHeadersListenerDetails
  | Electron.OnHeadersReceivedListenerDetails
type ExtensionAccess = {
  path: string
  hosts: readonly ExtensionUrlMatch[]
  alwaysRequireHosts: boolean
  feedback?: DnrMatchHistory
}
type SessionNetwork = {
  webRequest: Pick<Session['webRequest'], 'onHeadersReceived' | 'onCompleted' | 'onErrorOccurred'>
  extensions: Pick<Session['extensions'], 'getExtension'>
}
function visibleNetworkUrl(url: string): boolean {
  return (
    NETWORK.test(url) &&
    !url.startsWith(`${CHROME_WEB_STORE_ORIGIN}/`) &&
    !url.startsWith(STORE_OLD)
  )
}

function resourceType(type: Request['resourceType']): DnrRequestInfo['type'] {
  switch (type) {
    case 'mainFrame':
      return 'main_frame'
    case 'subFrame':
      return 'sub_frame'
    case 'xhr':
      return 'xmlhttprequest'
    case 'cspReport':
      return 'csp_report'
    case 'webSocket':
      return 'websocket'
    default:
      return type
  }
}

function allowedNetworkAction(action: DnrRequestAction | undefined): Electron.CallbackResponse {
  switch (action?.type) {
    case 'block':
    case 'collapse':
      return { cancel: true }
    case 'upgradeScheme':
    case 'redirect':
      // Electron's redirect hook does not enforce the extension-resource visibility grant.
      return action.redirectUrl && visibleNetworkUrl(action.redirectUrl)
        ? { redirectURL: action.redirectUrl }
        : {}
    default:
      return {}
  }
}

type EphemeralRules = { version: string; rules: readonly DnrRule[] }
const sessionRules = new WeakMap<object, Map<string, EphemeralRules>>()

export function forgetEphemeralRules(session: object, id: string): void {
  sessionRules.get(session)?.delete(id)
}

export class ExtensionNetworkSession {
  readonly engine = new DnrEngine()
  readonly frames: DnrFrameTracker
  private readonly access = new Map<string, ExtensionAccess>()
  private readonly pending = new Map<number, DnrRequestState>()
  private listening = false
  private readonly registeredRules = new Map<string, DnrExtensionRules>()

  constructor(
    private readonly session: SessionNetwork,
    private readonly admitted: () => boolean,
    private readonly isGuest: (id: number) => boolean,
    private readonly onClose?: () => void,
    private readonly storagePath: string | null = null
  ) {
    this.frames = new DnrFrameTracker((id) => (isGuest(id) ? id : -1))
  }

  async load(
    extension: Electron.Extension,
    source: string,
    permissions: readonly string[],
    hosts: readonly string[],
    installTime: number
  ): Promise<DnrExtensionRules | undefined> {
    const current = (): boolean =>
      this.admitted() && this.session.extensions.getExtension(extension.id)?.path === extension.path
    if (!current()) {
      return
    }
    const alwaysRequireHosts = !permissions.includes('declarativeNetRequest')
    const feedback = permissions.includes('declarativeNetRequestFeedback')
      ? new DnrMatchHistory()
      : undefined
    this.access.set(extension.id, {
      path: extension.path,
      alwaysRequireHosts,
      feedback,
      hosts: hosts.flatMap((pattern) => {
        const matcher = compileExtensionUrlPattern(pattern, 'host')
        return matcher ? [matcher] : []
      })
    })
    this.engine.setExtension(extension.id, {
      installTime,
      hostPermissionsAlwaysRequired: alwaysRequireHosts
    })
    const ephemeral = sessionRules.get(this.session) ?? new Map<string, EphemeralRules>()
    sessionRules.set(this.session, ephemeral)
    const entry = ephemeral.get(extension.id)
    if (entry?.version !== extension.version) {
      ephemeral.delete(extension.id)
    }
    const rules = new DnrExtensionRules(
      extension,
      source,
      this.storagePath,
      this.engine,
      current,
      () => this.rulesChanged(),
      (updated) => {
        if (updated.length) {
          ephemeral.set(extension.id, { version: extension.version, rules: updated })
        } else {
          ephemeral.delete(extension.id)
        }
      },
      feedback ? (filter) => feedback.read(filter, this.isGuest) : undefined
    )
    this.registeredRules.set(extension.id, rules)
    await rules.load(entry?.version === extension.version ? entry.rules : [])
    return rules
  }

  private rulesChanged(): void {
    this.pending.clear()
    if (!this.engine.hasRules('beforeRequest') && !this.engine.hasRules('headersReceived')) {
      this.stopListening()
      return
    }
    if (!this.listening) {
      this.listening = true
      this.session.webRequest.onHeadersReceived(NETWORK_FILTER, (details, callback) => {
        callback(this.headersReceived(details))
      })
      this.session.webRequest.onCompleted(NETWORK_FILTER, ({ id }) => {
        this.pending.delete(id)
      })
      this.session.webRequest.onErrorOccurred(NETWORK_FILTER, ({ id }) => {
        this.pending.delete(id)
      })
    }
  }

  unload(id: string): void {
    this.registeredRules.get(id)?.close()
    this.registeredRules.delete(id)
    if (this.access.delete(id)) {
      this.engine.removeExtension(id)
      this.rulesChanged()
    }
  }

  close(): void {
    for (const id of this.access.keys()) {
      this.unload(id)
    }
    this.onClose?.()
  }

  private stopListening(): void {
    if (this.listening) {
      this.listening = false
      this.session.webRequest.onHeadersReceived(null)
      this.session.webRequest.onCompleted(null)
      this.session.webRequest.onErrorOccurred(null)
    }
  }

  private info(details: Request): DnrRequestInfo | null {
    const id = details.webContentsId
    if (
      !this.admitted() ||
      !this.access.size ||
      id === undefined ||
      !this.isGuest(id) ||
      !this.listening ||
      !visibleNetworkUrl(details.url)
    ) {
      return null
    }
    const type = resourceType(details.resourceType)
    return {
      url: details.url,
      method: details.method,
      type,
      initiator: details.initiatorOrigin ?? null,
      tabId: id,
      topFrameOrigin: type === 'main_frame' ? null : this.frames.topOrigin(id)
    }
  }

  private hostAccess(id: string, info: DnrRequestInfo): 'allowed' | 'denied' {
    const access = this.access.get(id)
    if (!access || this.session.extensions.getExtension(id)?.path !== access.path) {
      return 'denied'
    }
    const url = URL.parse(info.url)
    const initiator = info.initiator ? URL.parse(info.initiator) : null
    return url &&
      access.hosts.some((matches) => matches(url)) &&
      (info.type === 'main_frame' ||
        !info.initiator ||
        (initiator && access.hosts.some((matches) => matches(initiator))))
      ? 'allowed'
      : 'denied'
  }

  private options(details: Request, info: DnrRequestInfo): DnrEvaluateOptions {
    const frame =
      this.frames.hasAllowStates() && details.frame && !details.frame.isDestroyed()
        ? details.frame
        : null
    const owner =
      info.type === 'main_frame' ? null : info.type === 'sub_frame' ? frame?.parent : frame
    return {
      frameAllow: owner ? this.frames.allowFor(owner.frameTreeNodeId) : undefined,
      extensionCurrent: (id) => {
        const access = this.access.get(id)
        return (
          access !== undefined && this.session.extensions.getExtension(id)?.path === access.path
        )
      },
      hostAccess: (id) => this.hostAccess(id, info)
    }
  }

  private noteNavigation(
    details: Request,
    info: DnrRequestInfo,
    responseHeaders?: DnrResponseHeaders
  ): void {
    if (info.type !== 'main_frame' && info.type !== 'sub_frame') {
      return
    }
    const frame = details.frame
    if (frame && !frame.isDestroyed()) {
      this.frames.noteNavigation(info.tabId, frame.frameTreeNodeId, {
        url: info.url,
        isPost: info.method.toUpperCase() === 'POST',
        responseHeaders
      })
    }
  }

  beforeRequest(details: Electron.OnBeforeRequestListenerDetails): Electron.CallbackResponse {
    this.pending.delete(details.id)
    const info = this.info(details)
    if (!info) {
      return {}
    }
    this.noteNavigation(details, info)
    const state = createDnrRequestState()
    const { actions } = this.engine.evaluateBeforeRequest(info, state, this.options(details, info))
    const result = allowedNetworkAction(actions[0])
    const action = actions[0]
    if (
      action &&
      (result.cancel ||
        result.redirectURL ||
        action.type === 'allow' ||
        action.type === 'allowAllRequests')
    ) {
      this.recordMatch(action, details.id, info.tabId)
    }
    if (
      !result.cancel &&
      !result.redirectURL &&
      (actions[0]?.type === 'modifyHeaders' ||
        (this.engine.hasRules('headersReceived') && state.allowByExtension.size > 0))
    ) {
      if (this.pending.size >= MAX_PENDING_REQUESTS) {
        const oldest = this.pending.keys().next().value
        if (oldest !== undefined) {
          this.pending.delete(oldest)
        }
      }
      this.pending.set(details.id, state)
    }
    return result
  }

  requestHeaders(details: Electron.OnBeforeSendHeadersListenerDetails): Record<string, string> {
    const state = this.pending.get(details.id)
    if (!state?.actions.some((action) => action.requestHeaders?.length)) {
      return details.requestHeaders
    }
    const info = this.info(details)
    if (!info) {
      return details.requestHeaders
    }
    const allowed = state.actions.filter(
      (action) => this.hostAccess(action.rule.extensionId, info) === 'allowed'
    )
    if (!allowed.length) {
      return details.requestHeaders
    }
    const result = applyDnrRequestHeaderActions(details.requestHeaders, allowed)
    this.recordMatches(result.appliedActions, details.id, info.tabId)
    return result.headers
  }

  private headersReceived(
    details: Electron.OnHeadersReceivedListenerDetails
  ): Electron.HeadersReceivedResponse {
    const state = this.pending.get(details.id) ?? createDnrRequestState()
    this.pending.delete(details.id)
    const info = this.info(details)
    if (!info) {
      return {}
    }
    for (const id of state.allowByExtension.keys()) {
      if (
        !this.access.has(id) ||
        (this.access.get(id)?.alwaysRequireHosts && this.hostAccess(id, info) === 'denied')
      ) {
        state.allowByExtension.delete(id)
      }
    }
    const headers = details.responseHeaders ?? {}
    this.noteNavigation(details, info, headers)
    const { actions, reportAllowMatch } = this.engine.evaluateHeadersReceived(
      info,
      headers,
      state,
      this.options(details, info)
    )
    const result = allowedNetworkAction(actions[0])
    const action = actions[0]
    if (action && (result.cancel || result.redirectURL || reportAllowMatch)) {
      this.recordMatch(action, details.id, info.tabId)
    }
    if (result.cancel) {
      return { cancel: true }
    }
    if (result.redirectURL) {
      // Synthesize a redirect without releasing the old response's cookies or body.
      return {
        statusLine: 'HTTP/1.1 302 Found',
        responseHeaders: { Location: [result.redirectURL] }
      }
    }
    const allowed = state.actions.filter(
      (action) =>
        action.responseHeaders?.length &&
        this.hostAccess(action.rule.extensionId, info) === 'allowed'
    )
    if (!allowed.length) {
      return {}
    }
    const modified = applyDnrResponseHeaderActions(headers, allowed)
    this.recordMatches(modified.appliedActions, details.id, info.tabId)
    return modified.appliedActions.length ? { responseHeaders: modified.headers } : {}
  }

  private recordMatches(
    actions: readonly DnrRequestAction[],
    requestId: number,
    tabId: number
  ): void {
    for (const action of actions) {
      this.recordMatch(action, requestId, tabId)
    }
  }

  private recordMatch(action: DnrRequestAction, requestId: number, tabId: number): void {
    this.access.get(action.rule.extensionId)?.feedback?.record(action, requestId, tabId)
  }
}
