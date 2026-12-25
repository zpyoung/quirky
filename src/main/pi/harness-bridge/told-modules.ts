// What the host tells an extension about its modules: which are on, and how the person set them.

import type { HarnessModuleSettings } from '../../../shared/harness-bridge/card-mode'
import type { HarnessHello } from '../../../shared/harness-bridge/harness-bridge-frames'
import { PRESENT_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import type { HostHarnessModule } from './host-module'

export type ToldModules = {
  on: ReadonlySet<string>
  settings: HarnessModuleSettings | undefined
}

/** The modules both sides have that may act now. */
export function modulesToTell(
  host: {
    enabled: () => ReadonlySet<string>
    settings?: () => HarnessModuleSettings
    modules: readonly HostHarnessModule[]
  },
  hello: HarnessHello
): ToldModules {
  const settings = host.settings?.()
  // An extension from before the settings would go on offering its tool.
  const leftOut = !hello.settings && settings?.present.cards === 'text' ? PRESENT_CONTRACT.id : null
  const on = [...host.enabled()].filter(
    (id) =>
      id !== leftOut &&
      hello.modules.includes(id) &&
      host.modules.some(({ contract }) => contract.id === id)
  )
  return { on: new Set(on), settings }
}

export const saysTheSame = (one: ToldModules, other: ToldModules): boolean =>
  one.on.size === other.on.size &&
  [...one.on].every((id) => other.on.has(id)) &&
  one.settings?.present.cards === other.settings?.present.cards
