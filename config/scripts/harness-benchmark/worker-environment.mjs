import path from 'node:path'

// An allowlist, so that neither a provider key nor this checkout's path reaches a worker
const INHERITED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR']

/** Whether `target` is `folder` or below it. */
export const isInside = (folder, target) => {
  const relative = path.relative(folder, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** What a worker inherits. `added` holds what its harness needs, such as its sign-in folder. */
export function workerEnvironment({ hidden, added = {}, source = process.env }) {
  const inherited = Object.fromEntries(
    INHERITED.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]]))
  )
  const searchPath = (inherited.PATH ?? '')
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry) && !hidden.some((folder) => isInside(folder, entry)))
  return { ...inherited, PATH: searchPath.join(path.delimiter), ...added }
}
