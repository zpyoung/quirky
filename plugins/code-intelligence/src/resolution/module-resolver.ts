import { posix } from 'node:path'
import type { z } from 'zod'
import { sourceLanguage } from '../extraction/source-language'
import type { ConfigurationFile } from './configuration-file'
import { linkedProjectPaths, typeScriptProject, type TypeScriptProject } from './typescript-project'

type Json = z.infer<ReturnType<typeof z.json>>
type PackageFile = Extract<ConfigurationFile, { kind: 'package' }>
type WorkspacePackage = PackageFile & { folder: string }

/** Which file an import loads. `file` is one this index doesn't parse. */
export type ModuleResolution =
  | { to: 'module' | 'file'; path: string }
  | { to: 'external' }
  | { to: 'missing' }

const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']

/** TypeScript sources import each other by the name of the file they compile to. */
const SOURCES_OF: readonly (readonly [RegExp, readonly string[]])[] = [
  [/\.js$/, ['.ts', '.tsx', '.d.ts']],
  [/\.jsx$/, ['.tsx', '.d.ts']],
  [/\.mjs$/, ['.mts', '.d.mts']],
  [/\.cjs$/, ['.cts', '.d.cts']]
]

function folders(relativePath: string): string[] {
  const found: string[] = []
  for (let at = posix.dirname(relativePath); ; at = posix.dirname(at)) {
    found.push(at)
    if (at === '.') {
      return found
    }
  }
}

/** Every file an `exports` entry can give, in the order its conditions are written. */
function exportTargets(value: Json): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.flatMap(exportTargets)
  }
  return value !== null && typeof value === 'object'
    ? Object.values(value).flatMap(exportTargets)
    : []
}

function matchingTargets(entries: Record<string, Json>, name: string): string[] {
  const own = entries[name]
  if (own !== undefined) {
    return exportTargets(own)
  }
  const patterns = Object.keys(entries)
    .filter((key) => key.includes('*'))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*'))
  for (const pattern of patterns) {
    const [prefix = '', suffix = ''] = pattern.split('*')
    if (
      name.startsWith(prefix) &&
      name.endsWith(suffix) &&
      name.length > prefix.length + suffix.length - 1
    ) {
      const middle = name.slice(prefix.length, name.length - suffix.length)
      return exportTargets(entries[pattern]!).map((target) => target.replaceAll('*', middle))
    }
  }
  return []
}

/** Finds modules by name inside one snapshot. It never looks at the disk or at `node_modules`. */
export class ModuleResolver {
  private readonly projects = new Map<string, TypeScriptProject>()
  private readonly packages = new Map<string, WorkspacePackage>()

  constructor(
    private readonly files: ReadonlySet<string>,
    private readonly configurations: ReadonlyMap<string, ConfigurationFile>,
    /** The only folder the snapshot holds, or null when it holds the whole workspace. */
    private readonly within: string | null = null
  ) {
    for (const path of [...configurations.keys()].sort()) {
      const file = configurations.get(path)
      if (file?.kind === 'package' && file.name && !this.packages.has(file.name)) {
        this.packages.set(file.name, { ...file, folder: posix.dirname(path) })
      }
    }
  }

  /** A resolver for the imports of one file. */
  from(importer: string): (specifier: string) => ModuleResolution {
    const project = this.projectOf(importer)
    return (specifier) => this.resolve(importer, project, specifier)
  }

  private resolve(
    importer: string,
    project: TypeScriptProject | null,
    specifier: string
  ): ModuleResolution {
    if (/^\.\.?(\/|$)/.test(specifier)) {
      const path = posix.join(posix.dirname(importer), specifier)
      return this.find(path) ?? this.absent([path])
    }
    if (specifier.startsWith('#')) {
      return this.packageImport(importer, specifier)
    }
    return (project && this.mapped(project, specifier)) ?? this.installed(specifier)
  }

  private mapped(project: TypeScriptProject, specifier: string): ModuleResolution | null {
    const mapping = project.mappings.find(({ prefix, suffix, exact }) =>
      exact
        ? specifier === prefix
        : specifier.length >= prefix.length + suffix.length &&
          specifier.startsWith(prefix) &&
          specifier.endsWith(suffix)
    )
    if (mapping) {
      const { prefix, suffix, targets } = mapping
      const middle = specifier.slice(prefix.length, specifier.length - suffix.length)
      const found = this.first(targets.map((target) => target.replace('*', middle)))
      if (found) {
        return found
      }
    }
    return project.baseUrl === null ? null : this.find(posix.join(project.baseUrl, specifier))
  }

  private packageImport(importer: string, specifier: string): ModuleResolution {
    for (const folder of folders(importer)) {
      const file = this.configurations.get(posix.join(folder, 'package.json'))
      if (file?.kind === 'package') {
        const targets = file.imports ? matchingTargets(file.imports, specifier) : []
        const outside = targets.find((target) => !target.startsWith('.'))
        const inside = targets
          .filter((target) => target.startsWith('.'))
          .map((target) => posix.join(folder, target))
        const found = this.first(inside)
        return found ?? (outside ? this.installed(outside) : this.absent(inside))
      }
    }
    return { to: 'missing' }
  }

  private installed(specifier: string): ModuleResolution {
    return this.workspacePackage(specifier) ?? { to: 'external' }
  }

  /** A file outside the captured folder may well exist, so it doesn't count as missing. */
  private absent(paths: readonly string[]): ModuleResolution {
    const { within } = this
    const captured = paths.every(
      (path) => within === null || path === within || path.startsWith(`${within}/`)
    )
    return { to: captured ? 'missing' : 'external' }
  }

  private workspacePackage(specifier: string): ModuleResolution | null {
    const [scope, name] = specifier.split('/')
    const packageName = specifier.startsWith('@') ? `${scope}/${name}` : scope
    const owner = packageName ? this.packages.get(packageName) : undefined
    if (!owner || !packageName) {
      return null
    }
    const { folder, exports, entries } = owner
    const inner = `.${specifier.slice(packageName.length)}`
    const conditions = exports !== null && typeof exports === 'object' && !Array.isArray(exports)
    const subpaths = conditions && Object.keys(exports).some((key) => key.startsWith('.'))
    const targets = subpaths
      ? matchingTargets(exports, inner)
      : inner === '.'
        ? [...exportTargets(exports), ...entries, 'index']
        : [inner]
    return this.first(targets.map((target) => posix.join(folder, target)))
  }

  private first(paths: readonly string[]): ModuleResolution | null {
    for (const path of paths) {
      const found = this.find(path)
      if (found) {
        return found
      }
    }
    return null
  }

  private find(path: string): ModuleResolution | null {
    const [clean = '', query] = path.split('?')
    const found = this.fileAt(posix.normalize(clean).replace(/\/$/, ''))
    if (found === null) {
      return null
    }
    // Bundlers give `./icon.svg?raw` a value of their own, not the module's exports.
    return { to: query === undefined && sourceLanguage(found) ? 'module' : 'file', path: found }
  }

  private fileAt(path: string): string | null {
    for (const [compiled, sources] of SOURCES_OF) {
      const source = compiled.test(path)
        ? sources.map((one) => path.replace(compiled, one)).find((one) => this.files.has(one))
        : undefined
      if (source) {
        return source
      }
    }
    if (this.files.has(path)) {
      return path
    }
    const folder = path === '.' ? '' : `${path}/`
    const names = [
      ...EXTENSIONS.map((extension) => `${path}${extension}`),
      ...EXTENSIONS.map((extension) => `${folder}index${extension}`)
    ]
    return names.find((name) => this.files.has(name)) ?? null
  }

  private projectOf(importer: string): TypeScriptProject | null {
    for (const folder of folders(importer)) {
      for (const name of ['tsconfig.json', 'jsconfig.json']) {
        const nearest = posix.join(folder, name)
        if (this.configurations.get(nearest)?.kind === 'project') {
          return this.covering(nearest, importer)
        }
      }
    }
    return null
  }

  /** A root project can leave its files to the projects it references. */
  private covering(nearest: string, importer: string): TypeScriptProject {
    const queue = [nearest]
    for (const path of queue) {
      if (this.project(path).covers(importer)) {
        return this.project(path)
      }
      const file = this.configurations.get(path)
      const linked =
        file?.kind === 'project' ? linkedProjectPaths(path, { ...file, extends: [] }) : []
      queue.push(...linked.filter((one) => !queue.includes(one)))
    }
    return this.project(nearest)
  }

  private project(path: string): TypeScriptProject {
    const known = this.projects.get(path)
    if (known) {
      return known
    }
    const project = typeScriptProject(path, this.configurations)
    this.projects.set(path, project)
    return project
  }
}
