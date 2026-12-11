import { getTerminalInputByteLength, TERMINAL_INPUT_MAX_BYTES } from './terminal-input'

export const TERMINAL_ORDERED_INPUT_CAPABILITY = 'terminal.ordered-input.v1'
export const TERMINAL_ORDERED_INPUT_WINDOW = 8
export const TERMINAL_ORDERED_INPUT_MAX_WAITERS = 128
export const TERMINAL_ORDERED_INPUT_MAX_BYTES = TERMINAL_INPUT_MAX_BYTES + 1024 * 1024

export type TerminalInputSessionBinding = {
  ptyId: string
  processIncarnation: string
  generation: number
}

export type TerminalOrderedInputDelivery = 'accepted' | 'refused' | 'unconfirmed'

export function terminalOrderedInputByteLength(params: { text?: string }): number {
  const { text, ...metadata } = params
  if ((text?.length ?? 0) > TERMINAL_INPUT_MAX_BYTES) {
    return Infinity
  }
  try {
    return (
      getTerminalInputByteLength(text ?? '') + getTerminalInputByteLength(JSON.stringify(metadata))
    )
  } catch {
    return Infinity
  }
}
