/** Runs an approved view's module; on its own so a test can stand in for the browser's loader. */
export function importPluginChatViewModule(url: string): Promise<unknown> {
  return import(/* @vite-ignore */ url)
}
