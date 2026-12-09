import {
  installExtensionBindings,
  type ExtensionWorkerBindingContext,
  type ExtensionWorkerBoot
} from '../../../../shared/browser-extension-bindings'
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
  bindEvents: typeof createWorkerEventBindings
): void {
  const bindEvent = bindEvents(boot.endpoint, boot.token, boot.proofPrefix ?? '')
  const onCommand = bindEvent('commands.onCommand')
  const onInstalled = bindEvent('runtime.onInstalled')
  const onMenuClicked = boot.contextMenus ? bindEvent('contextMenus.onClicked') : null
  const onActionClicked = boot.action ? bindEvent('action.onClicked') : null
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
  for (const root of roots) {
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
  }
}

export function browserExtensionWorkerSource(
  boot: Omit<ExtensionWorkerBoot, 'proofPrefix'>
): string {
  const configuration = JSON.stringify({ ...boot, proofPrefix: WORKER_EVENT_PROOF_PREFIX })
  return `(${installExtensionBindings.toString()})(${configuration}, context => (${installWorkerNamespaces.toString()})(context, (${createWorkerEventBindings.toString()})));\n`
}
