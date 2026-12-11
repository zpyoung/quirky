import type { TerminalInputAdmissionOptions } from './mobile-terminal-input-sender'

export type TerminalLiveInputSender = (
  handle: string,
  bytes: string,
  admission?: TerminalInputAdmissionOptions
) => Promise<boolean>
