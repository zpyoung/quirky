import { constants } from 'node:fs'
import { open, realpath, lstat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
class WorkflowPathError extends Error {}
function isENOENT(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
function insideDirectory(directory: string, candidate: string): boolean {
  const path = relative(directory, candidate)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

async function refuseSymlinkComponents(directory: string, candidate: string): Promise<void> {
  const parts = relative(directory, candidate).split(sep)
  let current = directory
  for (const part of parts) {
    current = join(current, part)
    const stats = await lstat(current).catch((error: unknown) => {
      if (isENOENT(error)) {
        throw new WorkflowPathError('No such file in the scratch folder')
      }
      throw error
    })
    if (stats.isSymbolicLink()) {
      throw new WorkflowPathError('A symlink cannot be read from the scratch folder')
    }
  }
}

/**
 * Text of one regular file the agent wrote inside `scratchDir`. Refuses a path outside it, any
 * symlink on the way, a file over `maxBytes` and anything that is not UTF-8 text.
 */
export async function readWorkflowScratchText(
  scratchDir: string,
  file: string,
  maxBytes: number
): Promise<string> {
  const directories = [resolve(scratchDir)]
  const canonical = await realpath(scratchDir).catch(() => null)
  if (canonical !== null && canonical !== directories[0]) {
    directories.push(canonical)
  }
  const candidate = resolve(directories[0] ?? scratchDir, file)
  const directory = directories.find((each) => insideDirectory(each, candidate))
  if (directory === undefined) {
    throw new WorkflowPathError('The file is outside the scratch folder')
  }
  await refuseSymlinkComponents(directory, candidate)
  const handle = await open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    (error: unknown) => {
      if (isENOENT(error)) {
        throw new WorkflowPathError('No such file in the scratch folder')
      }
      throw new WorkflowPathError('The file cannot be opened')
    }
  )
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      throw new WorkflowPathError('The path is not a regular file')
    }
    if (stats.size > maxBytes) {
      throw new WorkflowPathError(`The file is larger than ${maxBytes} bytes`)
    }
    const buffer = await handle.readFile()
    if (buffer.includes(0)) {
      throw new WorkflowPathError('The file is not text')
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch (error) {
    if (error instanceof WorkflowPathError) {
      throw error
    }
    throw new WorkflowPathError('The file is not readable UTF-8 text')
  } finally {
    await handle.close()
  }
}
