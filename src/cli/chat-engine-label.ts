/** How CLI text output names a chat: `chat (claude)`, or `chat` when its engine is unknown. */
export function formatCliChatLabel(engine: string | undefined): string {
  return engine ? `chat (${engine})` : 'chat'
}
