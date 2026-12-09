import { dirname } from 'node:path'

// Failed-delete rows show this message; name the blocking file or folder instead of Node's error text.
export function describeRemovalFailure(error: unknown): unknown {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  const file = error instanceof Error && 'path' in error ? error.path : undefined
  if (file === undefined || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) {
    return error
  }
  const path = String(file)
  const syscall = error instanceof Error && 'syscall' in error ? error.syscall : undefined
  return Object.assign(new Error(removalFailureMessage(code, path, syscall), { cause: error }), {
    code,
    path
  })
}

function removalFailureMessage(code: string, file: string, syscall: unknown): string {
  if (code === 'EBUSY') {
    return `${file} is open in another program. Close that program and delete again.`
  }
  if (code === 'EPERM') {
    return `${file} could not be deleted; it may be locked or owned by another user. Unlock it or change its owner, then delete again.`
  }
  const folder = blockingFolder(file, syscall)
  if (folder === undefined) {
    return `${file} could not be deleted: permission denied. Check the owner and permissions of it and its folders, then delete again.`
  }
  return `${file} could not be deleted: you do not have permission to change ${folder} (it may be owned by another user). Change its owner or permissions, then delete again.`
}

// unlink/rmdir need write access to the containing folder, lstat needs search access to it, and
// listing needs read access to the folder itself. Other syscalls do not identify a folder.
function blockingFolder(file: string, syscall: unknown): string | undefined {
  if (syscall === 'scandir') {
    return file
  }
  if (syscall === 'unlink' || syscall === 'rmdir' || syscall === 'lstat') {
    return dirname(file)
  }
  return undefined
}
