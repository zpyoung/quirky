import { redactString } from '../observability/redactor'
import { STDERR_TAIL_MAX_CHARS } from '../provider-process/managed-provider-process'

/** A saturated tail may start inside a key or a credential line. */
export function redactHermesAcpStderr(tail: string): string {
  if (tail.length >= STDERR_TAIL_MAX_CHARS) {
    const firstBreak = tail.indexOf('\n')
    tail = firstBreak === -1 ? '' : tail.slice(firstBreak + 1)
    const end = /-----END [A-Z ]+-----/.exec(tail)
    const start = tail.indexOf('-----BEGIN ')
    if (end && (start === -1 || start > end.index)) {
      tail = tail.slice(end.index + end[0].length)
    }
  }
  return redactString(tail).trim()
}
