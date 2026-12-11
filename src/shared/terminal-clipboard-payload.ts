export type TerminalClipboardReadTarget = {
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
}

export type TerminalClipboardPayload =
  | { kind: 'empty' }
  | { kind: 'text'; text: string }
  | { kind: 'files'; paths: string[] }
  | { kind: 'image'; path: string }
