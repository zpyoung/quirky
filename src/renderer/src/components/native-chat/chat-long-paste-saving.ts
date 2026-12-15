const saving = new Set<string>()

export function markChatPasteSaving(token: string): void {
  saving.add(token)
}

export function finishChatPasteSaving(token: string): void {
  saving.delete(token)
}

export function isChatPasteSaving(token: string): boolean {
  return saving.has(token)
}
