import { escapeTerminalControlCharacters } from '../../../shared/terminal-control-character-escape'

export function compactOrchestrationText(value: string, limit = 160): string {
  const line = escapeTerminalControlCharacters(value).replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}
