import { chatHostLazyModules, chatHostModules } from 'virtual:quirky-chat-host-modules'
import {
  CHAT_VIEW_CONTRACT_VERSION,
  ChatHostModuleMissing,
  type ChatHostModuleRegistry
} from './chat-view-contract'

declare global {
  var __quirkyChatHost: ChatHostModuleRegistry | undefined
}

type HostModule = Readonly<Record<string, unknown>>

function hostModuleFor(id: string): HostModule | undefined {
  return Object.hasOwn(chatHostModules, id) ? chatHostModules[id] : undefined
}

function lazyLoaderFor(id: string): (() => Promise<HostModule>) | undefined {
  return Object.hasOwn(chatHostLazyModules, id) ? chatHostLazyModules[id] : undefined
}

function missingNames(id: string, names: readonly string[]): string[] {
  const hostModule = hostModuleFor(id)
  if (!hostModule) {
    return lazyLoaderFor(id) ? [] : names.map((name) => `${id}#${name}`)
  }
  return names
    .filter((name) => name !== '*' && !Object.hasOwn(hostModule, name))
    .map((name) => `${id}#${name}`)
}

const registry: ChatHostModuleRegistry = {
  contract: CHAT_VIEW_CONTRACT_VERSION,
  require(id) {
    const hostModule = hostModuleFor(id)
    if (!hostModule) {
      throw new ChatHostModuleMissing(id)
    }
    return hostModule
  },
  async load(id) {
    const loader = lazyLoaderFor(id)
    if (loader) {
      return loader()
    }
    return registry.require(id)
  },
  missing(requires) {
    return Object.entries(requires).flatMap(([id, names]) => missingNames(id, names))
  }
}

/** Exposes the host modules to installed Chat releases; safe to call more than once. */
export function installChatHostModuleRegistry(): ChatHostModuleRegistry {
  globalThis.__quirkyChatHost ??= registry
  return globalThis.__quirkyChatHost
}
