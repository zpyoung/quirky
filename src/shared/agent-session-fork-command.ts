export const SIDE_CHAT_COMMAND_NAMES = ['btw', 'side'] as const
export type SideChatCommandName = (typeof SIDE_CHAT_COMMAND_NAMES)[number]

export function isSideChatCommand(name: string): name is SideChatCommandName {
  return name === 'btw' || name === 'side'
}

export function parseChatForkCommand(
  text: string
):
  | { kind: 'fork'; extra: string }
  | { kind: 'side'; name: SideChatCommandName; question: string }
  | null {
  const match = /^\/(fork|btw|side)(?:\s+([\s\S]*))?$/i.exec(text.trim())
  if (!match) {
    return null
  }
  const rest = match[2]?.trim() ?? ''
  const name = match[1]?.toLowerCase()
  return name === 'fork'
    ? { kind: 'fork', extra: rest }
    : name && isSideChatCommand(name)
      ? { kind: 'side', name, question: rest }
      : null
}
