import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'

async function filesBelow(folder) {
  try {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    return entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) => path.join(entry.parentPath, entry.name))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  }
}

/**
 * Remembers the conversations a sign-in folder holds, and returns a function that removes only the
 * ones added since. Otherwise a worker could read how an earlier attempt solved its task.
 */
export async function watchForTraces(signInFolder, traceFolders) {
  const folders = traceFolders.map((name) => path.join(signInFolder, name))
  const list = async () => (await Promise.all(folders.map(filesBelow))).flat()
  const before = new Set(await list())
  return async () => {
    const added = (await list()).filter((file) => !before.has(file))
    await Promise.all(added.map((file) => rm(file, { force: true })))
  }
}
