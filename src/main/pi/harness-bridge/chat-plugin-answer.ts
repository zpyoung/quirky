/** Why no plugin here can answer a chat. */
export type MissingChatPlugin = 'no-provider' | 'not-enabled' | 'not-granted' | 'outdated'

export type ChatPluginAnswer =
  | { status: 'ok'; value: unknown }
  /** The grant, the approval or the plugin's version is no longer the one that was asked. */
  | { status: 'gone'; reason: 'not-granted' | 'changed' }
  | { status: 'failed'; code: string }
