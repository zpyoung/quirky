import { holdsCredential } from './address-credentials'
import { ReferenceRefusal } from './reference-refusal'

const MAX_PATH_LENGTH = 1024

/** A path inside a project or workspace, with `.` for its root. Never an absolute path. */
export function normalizeRelativePath(input: string): string {
  const segments = input.split('/')
  if (
    !input ||
    input.length > MAX_PATH_LENGTH ||
    /^[/~]|^[a-z]:|:\/\/|\\|\p{Cc}/iu.test(input) ||
    segments.includes('..')
  ) {
    throw new ReferenceRefusal('invalid_path')
  }
  if (holdsCredential(input)) {
    throw new ReferenceRefusal('credentials_refused')
  }
  return segments.filter((segment) => segment && segment !== '.').join('/') || '.'
}
