// The low byte of an extended SQLite result code is the code itself.
const SQLITE = new Map([
  [8, 'the file is read-only'],
  [10, 'the disk could not be read or written'],
  [11, 'the file is damaged'],
  [13, 'the disk is full'],
  [14, 'the file could not be opened'],
  [26, 'the file is damaged']
])
const FILES = new Map([
  ['ENOSPC', 'the disk is full'],
  ['EDQUOT', 'the disk quota is used up'],
  ['EFBIG', 'the file may not grow any further'],
  ['EROFS', 'the disk is read-only'],
  ['EACCES', 'the file could not be opened'],
  ['EPERM', 'the file could not be opened'],
  ['EIO', 'the disk could not be read or written']
])

/** What went wrong with the disk, in a person's words; null when the disk is not the reason. */
export function storageProblem(error) {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const problem =
      typeof cause.errcode === 'number' ? SQLITE.get(cause.errcode & 0xff) : FILES.get(cause.code)
    if (problem) {
      return problem
    }
  }
  return null
}

export const storageFailureMessage = (problem) =>
  `This chat's saved session could not be used: ${problem}. What was saved is still there, and its work is paused. Fix that, then send a message to go on.`
