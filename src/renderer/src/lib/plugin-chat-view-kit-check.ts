import { PLUGIN_CHAT_VIEW_KIT_MAJORS } from '../../../shared/plugins/plugin-chat-view'

type KitModules = Readonly<Record<string, Readonly<Record<string, unknown>>>>

/** The `module#name` entries a view needs that `modules` doesn't have; `*` asks for the module. */
export function missingChatViewKitNames(
  requires: readonly string[],
  modules: KitModules
): string[] {
  return requires.filter((entry) => {
    const [id = '', name = ''] = entry.split('#')
    if (!Object.hasOwn(modules, id)) {
      return true
    }
    return name !== '*' && !Object.hasOwn(modules[id]!, name)
  })
}

/** What keeps this window from running a view that needs `kitMajor` and `requires`, if anything.
 *  Loads the kit, so it is asked only about an approved view. */
export async function chatViewKitShortfall(
  kitMajor: number,
  requires: readonly string[]
): Promise<string | null> {
  if (!PLUGIN_CHAT_VIEW_KIT_MAJORS.includes(kitMajor)) {
    return `chat-view@${kitMajor}`
  }
  // Lazy, so the kit stays out of the renderer's boot graph.
  const { installChatViewKitGlobal } =
    await import('@/components/chat-view-kit/chat-view-kit-global')
  const missing = missingChatViewKitNames(requires, installChatViewKitGlobal())
  return missing.length > 0 ? missing.join(', ') : null
}
