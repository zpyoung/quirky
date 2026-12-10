import { STRUCTURED_WORKER_HANDLE_PREFIX } from './structured-worker-handle'

const TERMINAL_HANDLE_PREFIXES = ['term_', STRUCTURED_WORKER_HANDLE_PREFIX] as const

export function isTerminalHandle(token: string): boolean {
  return TERMINAL_HANDLE_PREFIXES.some((prefix) => token.startsWith(prefix))
}
