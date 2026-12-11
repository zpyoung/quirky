import {
  installExtensionBindings,
  type ExtensionWorkerBindingContext,
  type ExtensionWorkerBoot
} from '../../../../shared/browser-extension-bindings'
import { navigationUrlFilter } from './navigation-url-filter'
import { navigationEvents } from './web-navigation'
import { WEB_REQUEST_EVENTS, type ExtensionWebRequestEvent } from './web-request-filter'
import { createWorkerEventBindings } from './worker-event-bindings'
import { WORKER_EVENT_PROOF_PREFIX } from './worker-protocol'

// Serialized with the common worker and document bindings.
function installWorkerNamespaces(
  {
    boot,
    roots,
    object,
    callable,
    namespace,
    install,
    method,
    invoke,
    withLastError
  }: ExtensionWorkerBindingContext,
  bindEvents: typeof createWorkerEventBindings,
  filterUrl: typeof navigationUrlFilter,
  events: typeof navigationEvents,
  requestEvents: readonly ExtensionWebRequestEvent[]
): () => Promise<void> {
  const {
    bind: bindEvent,
    ready,
    gesture
  } = bindEvents(
    boot.endpoint,
    boot.token,
    boot.proofPrefix ?? '',
    boot.webNavigation ? events.map((name) => `webNavigation.${name}` as const) : []
  )
  const onCommand = bindEvent('commands.onCommand')
  const onInstalled = bindEvent('runtime.onInstalled')
  const onMenuClicked = boot.contextMenus ? bindEvent('contextMenus.onClicked') : null
  const onActionClicked = boot.action ? bindEvent('action.onClicked') : null
  const onCookieChanged = boot.cookies ? bindEvent('cookies.onChanged') : null
  const getAllCommands = method('commands.getAll')
  const updateMenu = method('contextMenus.update')
  const removeMenu = method('contextMenus.remove')
  const removeAllMenus = method('contextMenus.removeAll')
  const createNotification = boot.notifications ? method('notifications.create') : null
  const notifications = createNotification
    ? {
        create: (...args: unknown[]) => {
          // The omitted ID in create(undefined, options[, callback]) crosses JSON as null.
          if (args[0] === undefined && object(args[1])) {
            args[0] = null
          }
          return createNotification(...args)
        },
        update: method('notifications.update'),
        clear: method('notifications.clear'),
        getAll: method('notifications.getAll'),
        getPermissionLevel: method('notifications.getPermissionLevel'),
        onClicked: bindEvent('notifications.onClicked'),
        onButtonClicked: bindEvent('notifications.onButtonClicked'),
        onClosed: bindEvent('notifications.onClosed'),
        onPermissionLevelChanged: bindEvent('notifications.onPermissionLevelChanged')
      }
    : null
  let nextMenuId = 0
  function createMenu(properties: unknown, callback?: unknown): unknown {
    if (
      !object(properties) ||
      Array.isArray(properties) ||
      'onclick' in properties ||
      (callback !== undefined && !callable(callback))
    ) {
      throw new TypeError('Invalid context menu arguments; use contextMenus.onClicked in a worker')
    }
    nextMenuId ||= crypto.getRandomValues(new Uint32Array(1))[0] >>> 1
    const id = properties.id ?? ++nextMenuId
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) {
      throw new TypeError('Invalid context menu id')
    }
    void invoke('contextMenus.create', [{ ...properties, id }]).then(
      () => {
        if (callable(callback)) {
          callback()
        }
      },
      (error: unknown) => {
        if (callable(callback)) {
          withLastError(error, callback)
        } else {
          console.error('chrome.contextMenus.create:', error)
        }
      }
    )
    return id
  }
  const navigation = boot.webNavigation
    ? events.map((key) => {
        type Listener = (...args: unknown[]) => unknown
        const event = bindEvent(`webNavigation.${key}`)
        const bindings = new Map<Listener, Listener>()
        return [
          key,
          {
            addListener(listener: unknown, filter?: unknown) {
              if (!callable(listener)) {
                throw new TypeError('Expected a webNavigation listener')
              }
              if (bindings.has(listener)) {
                return
              }
              const accept = filterUrl(filter, object)
              const wrapped: Listener = (details) =>
                object(details) && accept(details) ? listener(details) : undefined
              bindings.set(listener, wrapped)
              event.addListener(wrapped)
            },
            removeListener(listener: unknown) {
              const wrapped = callable(listener) ? bindings.get(listener) : undefined
              if (wrapped && callable(listener)) {
                bindings.delete(listener)
                event.removeListener(wrapped)
              }
            },
            hasListener: (listener: unknown) => callable(listener) && bindings.has(listener),
            hasListeners: () => bindings.size > 0
          }
        ] as const
      })
    : []
  const requestBindings = boot.webRequest
    ? requestEvents.map((name) => [name.slice('webRequest.'.length), bindEvent(name)] as const)
    : []
  for (const root of roots) {
    if (onCookieChanged) {
      install(namespace(root, 'cookies'), 'onChanged', onCookieChanged)
    }
    if (boot.dnr) {
      const dnr = namespace(root, 'declarativeNetRequest')
      for (const name of [
        'isRegexSupported',
        'getDynamicRules',
        'updateDynamicRules',
        'getSessionRules',
        'updateSessionRules',
        'getEnabledRulesets',
        'updateEnabledRulesets',
        'getDisabledRuleIds',
        'updateStaticRules',
        'getAvailableStaticRuleCount',
        'getMatchedRules'
      ]) {
        install(dnr, name, method(`declarativeNetRequest.${name}`))
      }
    }
    if (boot.webRequest) {
      const requests = namespace(root, 'webRequest')
      for (const [name, event] of requestBindings) {
        install(requests, name, event)
      }
    }
    const tabs = namespace(root, 'tabs')
    for (const key of [
      'update',
      'reload',
      'goBack',
      'goForward',
      'detectLanguage',
      'create',
      'duplicate',
      'remove',
      'move',
      'discard'
    ]) {
      install(tabs, key, method(`tabs.${key}`))
    }
    install(tabs, 'captureVisibleTab', method('tabs.captureVisibleTab', gesture))
    const management = namespace(root, 'management')
    install(management, 'getSelf', method('management.getSelf'))
    install(management, 'uninstallSelf', method('management.uninstallSelf'))
    if (boot.management) {
      for (const key of ['get', 'getAll', 'setEnabled']) {
        install(management, key, method(`management.${key}`))
      }
    }
    if (boot.webNavigation) {
      const api = namespace(root, 'webNavigation')
      install(api, 'getFrame', method('webNavigation.getFrame'))
      install(api, 'getAllFrames', method('webNavigation.getAllFrames'))
      for (const [key, event] of navigation) {
        install(api, key, event)
      }
    }
    install(namespace(root, 'runtime'), 'onInstalled', onInstalled)
    const commands = namespace(root, 'commands')
    install(commands, 'getAll', getAllCommands)
    install(commands, 'onCommand', onCommand)
    if (onMenuClicked) {
      const menus = namespace(root, 'contextMenus')
      install(menus, 'create', createMenu)
      install(menus, 'update', updateMenu)
      install(menus, 'remove', removeMenu)
      install(menus, 'removeAll', removeAllMenus)
      install(menus, 'onClicked', onMenuClicked)
      install(menus, 'ACTION_MENU_TOP_LEVEL_LIMIT', 6)
    }
    if (onActionClicked) {
      install(namespace(root, 'action'), 'onClicked', onActionClicked)
    }
    if (notifications) {
      const target = namespace(root, 'notifications')
      for (const [key, value] of Object.entries(notifications)) {
        install(target, key, value)
      }
    }
    if (boot.sidePanel) {
      const panel = namespace(root, 'sidePanel')
      for (const key of [
        'getOptions',
        'setOptions',
        'getPanelBehavior',
        'setPanelBehavior',
        'open',
        'close'
      ]) {
        install(panel, key, method(`sidePanel.${key}`, key === 'open' ? gesture : undefined))
      }
    }
  }
  return ready
}

export function browserExtensionWorkerSource(
  boot: Omit<ExtensionWorkerBoot, 'proofPrefix'>
): string {
  const configuration = JSON.stringify({ ...boot, proofPrefix: WORKER_EVENT_PROOF_PREFIX })
  return `(${installExtensionBindings.toString()})(${configuration}, context => (${installWorkerNamespaces.toString()})(context, (${createWorkerEventBindings.toString()}), (${navigationUrlFilter.toString()}), ${JSON.stringify(navigationEvents)}, ${JSON.stringify(WEB_REQUEST_EVENTS)}));\n`
}
