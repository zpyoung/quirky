import { posix } from 'node:path'
import type { ConfigurationFile } from './configuration-file'

type ProjectFile = Extract<ConfigurationFile, { kind: 'project' }>

export type PathMapping = { prefix: string; suffix: string; exact: boolean; targets: string[] }

/** One project's settings after `extends`, with every path relative to the workspace. */
export type TypeScriptProject = {
  baseUrl: string | null
  mappings: PathMapping[]
  covers: (relativePath: string) => boolean
}

type Inherited = Pick<TypeScriptProject, 'baseUrl' | 'mappings'> & {
  files: string[] | null
  include: string[] | null
  exclude: string[] | null
}

const EMPTY: Inherited = {
  baseUrl: null,
  mappings: [],
  files: null,
  include: null,
  exclude: null
}

function pathMappings(paths: Record<string, string[]>, from: string): PathMapping[] {
  return Object.entries(paths)
    .map(([pattern, targets]) => {
      const star = pattern.indexOf('*')
      return {
        prefix: star === -1 ? pattern : pattern.slice(0, star),
        suffix: star === -1 ? '' : pattern.slice(star + 1),
        exact: star === -1,
        targets: targets.map((target) => posix.join(from, target))
      }
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.prefix.length - a.prefix.length)
}

/** `**` crosses folders, `*` and `?` don't. A pattern without either names a file or a folder. */
function globMatcher(pattern: string): (relativePath: string) => boolean {
  const clean = posix.normalize(pattern).replace(/\/$/, '')
  if (clean === '.') {
    return () => true
  }
  const source = clean
    .split('/')
    .map((segment) =>
      segment === '**'
        ? '(?:[^/]+/)*'
        : `${segment
            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replaceAll('*', '[^/]*')
            .replaceAll('?', '[^/]')}/`
    )
    .join('')
    .replace(/\/$/, '')
  // A trailing `**` was left open by its own group and takes the file name as well.
  const matcher =
    clean.endsWith('/**') || clean === '**'
      ? new RegExp(`^${source}[^/]+$`)
      : new RegExp(`^${source}${/[*?]/.test(clean) ? '' : '(?:/.*)?'}$`)
  return (relativePath) => matcher.test(relativePath)
}

/** Reads one project file with everything it extends inside the workspace. */
export function typeScriptProject(
  path: string,
  configurations: ReadonlyMap<string, ConfigurationFile>
): TypeScriptProject {
  const inherit = (at: string, seen: ReadonlySet<string>): Inherited => {
    const file = configurations.get(at)
    if (file?.kind !== 'project' || seen.has(at)) {
      return EMPTY
    }
    const folder = posix.dirname(at)
    const inner = new Set(seen).add(at)
    const parents = file.extends
      .map((parent) => extendedPath(folder, parent))
      .filter((parent) => parent !== null)
      .map((parent) => inherit(parent, inner))
    const base = parents.reduce<Inherited>(
      (merged, parent) => ({
        baseUrl: parent.baseUrl ?? merged.baseUrl,
        mappings: parent.mappings.length > 0 ? parent.mappings : merged.mappings,
        files: parent.files ?? merged.files,
        include: parent.include ?? merged.include,
        exclude: parent.exclude ?? merged.exclude
      }),
      EMPTY
    )
    const within = (list: string[] | null) => list?.map((one) => posix.join(folder, one)) ?? null
    const baseUrl = file.baseUrl === null ? base.baseUrl : posix.join(folder, file.baseUrl)
    return {
      baseUrl,
      mappings: file.paths ? pathMappings(file.paths, baseUrl ?? folder) : base.mappings,
      files: within(file.files) ?? base.files,
      include: within(file.include) ?? base.include,
      exclude: within(file.exclude) ?? base.exclude
    }
  }
  const { baseUrl, mappings, files, include, exclude } = inherit(path, new Set())
  const everything = [posix.join(posix.dirname(path), '**/*')]
  const included = (include ?? (files ? [] : everything)).map(globMatcher)
  const excluded = (exclude ?? []).map(globMatcher)
  const named = new Set(files)
  return {
    baseUrl,
    mappings,
    covers: (relativePath) =>
      named.has(relativePath) ||
      (included.some((matches) => matches(relativePath)) &&
        !excluded.some((matches) => matches(relativePath)))
  }
}

/** The project file a relative `extends` names. Published presets are outside the snapshot. */
export function extendedPath(folder: string, parent: string): string | null {
  if (!parent.startsWith('.')) {
    return null
  }
  const path = posix.join(folder, parent)
  return path.endsWith('.json') ? path : `${path}.json`
}

/** The project file a reference names, which can be its folder. */
export function referencedPath(folder: string, reference: string): string {
  const path = posix.join(folder, reference)
  return path.endsWith('.json') ? path : posix.join(path, 'tsconfig.json')
}

export function linkedProjectPaths(path: string, file: ProjectFile): string[] {
  const folder = posix.dirname(path)
  return [
    ...file.extends.map((parent) => extendedPath(folder, parent)),
    ...file.references.map((reference) => referencedPath(folder, reference))
  ].filter((one) => one !== null)
}
