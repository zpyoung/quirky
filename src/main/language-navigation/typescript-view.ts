import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type ts from 'typescript-api'
import type {
  LanguageOverlay,
  LanguagePartialReason
} from '../../shared/plugins/language-navigation'
import type { CompilerLibraries } from './compiler-libraries'
import {
  withoutByteOrderMark,
  type ContainedWorkspaceFiles,
  type FileVersion
} from './contained-workspace-files'

export type Compiler = typeof ts

// The compiler sees these stand-ins, so no message or answer can quote where a workspace lives.
const WORKSPACE = '/workspace'
const LIBRARIES = '/typescript'
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
const ROOT_CONFIGURATIONS = ['tsconfig.json', 'jsconfig.json']
const NO_INPUTS_DIAGNOSTIC = 18003
const MAX_NAMED_DOCUMENTS = 32

type Project = {
  configuration: string | null
  files: string[]
  options: ts.CompilerOptions
  /** The project files it refers to. */
  references: string[]
  errors: boolean
}

/** The workspace path of a file the compiler named, or null for a standard library file. */
export function workspacePath(fileName: string): string | null {
  return fileName.startsWith(`${WORKSPACE}/`) ? fileName.slice(WORKSPACE.length + 1) : null
}

function insideWorkspace(path: string): string | null {
  const normalized = posix.normalize(path)
  return normalized === WORKSPACE ? '' : workspacePath(normalized)
}

export function withoutWorkspaceRoot(message: string): string {
  return message.replaceAll(`${WORKSPACE}/`, '')
}

export class ConfigurationUnavailable extends Error {}

/** One set of unsaved buffers over the workspace, with a program of its own. */
export class TypescriptView {
  readonly service: ts.LanguageService
  private readonly buffers: ReadonlyMap<string, FileVersion & { version: string }>
  private project: Project | null = null
  /** The projects that `project` refers to, read only to find the one that covers a document. */
  private readonly referred = new Map<string, Project | null>()
  private epoch = -1
  private hasUnusableSource = false
  private resolutionsInvalid = false
  private resolutionCache: ts.ModuleResolutionCache | null = null
  /** Settings and package manifests, whose edits change how imports resolve. */
  private readonly inputs = new Map<string, string>()
  /** Imports that led nowhere, by the file that has them. */
  private readonly unresolved = new Map<string, Set<string>>()
  /** Documents asked about that the project does not include itself. */
  private named: string[] = []
  private generation: { program: ts.Program; digest: string } | null = null
  /** Whether it holds a program, which is what a view costs. */
  isLoaded = false

  constructor(
    private readonly compiler: Compiler,
    private readonly files: ContainedWorkspaceFiles,
    private readonly libraries: CompilerLibraries,
    private readonly configuration: string | null,
    readonly overlays: readonly LanguageOverlay[],
    cancellation: ts.HostCancellationToken
  ) {
    this.buffers = new Map(
      overlays.map(({ relativePath, version, content }) => [
        relativePath,
        {
          version,
          digest: createHash('sha256').update(content, 'utf8').digest('hex'),
          text: withoutByteOrderMark(content)
        }
      ])
    )
    const host: ts.LanguageServiceHost & { hasInvalidatedResolutions: () => boolean } = {
      getCompilationSettings: () => this.settings().options,
      getScriptFileNames: () => [...new Set([...this.settings().files, ...this.named])],
      getScriptVersion: (name) => this.version(name),
      getScriptSnapshot: (name) => {
        const text = this.text(name)
        return text === undefined ? undefined : compiler.ScriptSnapshot.fromString(text)
      },
      getCancellationToken: () => cancellation,
      getCurrentDirectory: () => WORKSPACE,
      getDefaultLibFileName: (options) => `${LIBRARIES}/${compiler.getDefaultLibFileName(options)}`,
      useCaseSensitiveFileNames: () => true,
      fileExists: (name) => this.fileExists(name),
      readFile: (name) => this.readInput(name),
      directoryExists: (name) => this.isFolder(name),
      getDirectories: (name) => this.entries(name).directories,
      realpath: (name) => this.realpath(name),
      hasInvalidatedResolutions: () => this.resolutionsInvalid,
      resolveModuleNameLiterals: (literals, from, redirect, options, file, reused) =>
        this.resolveImports(literals, from, redirect, options, file, reused)
    }
    this.service = compiler.createLanguageService(
      host,
      compiler.createDocumentRegistry(true, WORKSPACE)
    )
  }

  dispose(): void {
    this.service.dispose()
  }

  read(relativePath: string): FileVersion | null {
    return this.buffers.get(relativePath) ?? this.files.read(relativePath)
  }

  fileName(relativePath: string): string {
    return `${WORKSPACE}/${relativePath}`
  }

  overlay(relativePath: string): LanguageOverlay | undefined {
    return this.overlays.find((overlay) => overlay.relativePath === relativePath)
  }

  /** The project file that covers a document: this view's own, or the first it refers to that lists
   *  the document when its own doesn't. */
  coveringConfiguration(document: string): string | null {
    this.refresh()
    const { configuration, files, references } = this.settings()
    const fileName = this.fileName(document)
    const waiting = new Set(files.includes(fileName) ? [] : references)
    // A set also visits what is added on the way, each name once, so a circle ends.
    for (const reference of waiting) {
      const project = this.referredProject(reference)
      if (project?.files.includes(fileName)) {
        return reference
      }
      for (const further of project?.references ?? []) {
        waiting.add(further)
      }
    }
    return configuration
  }

  private referredProject(configuration: string): Project | null {
    const known = this.referred.get(configuration)
    if (known !== undefined) {
      return known
    }
    // Names are enough to look for one; reading every file of every project is not.
    const project =
      this.read(configuration) === null
        ? null
        : this.parseProject(configuration, (...search) => this.matchingFiles(...search))
    this.referred.set(configuration, project)
    return project
  }

  /** Forgets what was read from settings and folders that changed since. */
  private refresh(): void {
    const stale =
      this.epoch !== this.files.epoch ||
      [...this.inputs].some(([name, version]) => this.version(name) !== version)
    if (stale) {
      this.epoch = this.files.epoch
      this.inputs.clear()
      this.project = null
      this.referred.clear()
      this.hasUnusableSource = false
      this.resolutionCache = null
      this.resolutionsInvalid = true
    }
  }

  /** The program for this moment's files, or null when the project cannot load the document. */
  programFor(document: string): ts.Program | null {
    this.refresh()
    this.isLoaded = true
    this.settings()
    const fileName = this.fileName(document)
    let program = this.program()
    if (!program.getSourceFile(fileName)) {
      this.named = [...this.named.slice(1 - MAX_NAMED_DOCUMENTS), fileName]
      program = this.program()
    }
    this.resolutionsInvalid = false
    return program.getSourceFile(fileName) ? program : null
  }

  private program(): ts.Program {
    const program = this.service.getProgram()
    if (!program) {
      throw new Error('no_program')
    }
    return program
  }

  /** Changes with any project file, setting or buffer this program was built from. */
  generationOf(program: ts.Program): string {
    if (this.generation?.program !== program) {
      const { configuration, options } = this.settings()
      const hash = createHash('sha256').update(
        `quirky.language-program.1\0${this.compiler.version}\0${configuration ?? ''}\0${JSON.stringify(options)}\0`
      )
      const names = program.getSourceFiles().map((file) => file.fileName)
      for (const name of names.toSorted()) {
        hash.update(`${name}\0${this.version(name)}\0`)
      }
      this.generation = { program, digest: hash.digest('hex') }
    }
    return this.generation.digest
  }

  configurationName(): string | null {
    return this.settings().configuration
  }

  /** What this program is known to lack. */
  gaps(program: ts.Program, document: string): LanguagePartialReason[] {
    const { configuration, errors, files } = this.settings()
    const fileName = this.fileName(document)
    const gaps: LanguagePartialReason[] = []
    if (this.hasUnresolvedImport(program)) {
      gaps.push('unresolved_imports')
    }
    if (this.hasUnusableSource) {
      gaps.push('unreadable_source')
    }
    if (errors || program.getOptionsDiagnostics().length > 0) {
      gaps.push('configuration_errors')
    }
    if (configuration !== null && this.named.includes(fileName) && !files.includes(fileName)) {
      gaps.push('outside_configuration')
    }
    return gaps
  }

  private hasUnresolvedImport(program: ts.Program): boolean {
    // `declare module '*.css'` answers for imports that no file does.
    const ambient = program
      .getTypeChecker()
      .getAmbientModules()
      .map((module) => module.name.slice(1, -1).split('*'))
    const declared = (name: string) =>
      ambient.some(([before = '', after]) =>
        after === undefined ? name === before : name.startsWith(before) && name.endsWith(after)
      )
    return [...this.unresolved].some(
      ([fileName, names]) =>
        names.size > 0 &&
        !fileName.includes('/node_modules/') &&
        program.getSourceFile(fileName) &&
        [...names].some((name) => !declared(name))
    )
  }

  private settings(): Project {
    this.project ??= this.readProject()
    return this.project
  }

  private readProject(): Project {
    const { compiler } = this
    const configuration =
      this.configuration ?? ROOT_CONFIGURATIONS.find((name) => this.read(name) !== null) ?? null
    if (configuration === null) {
      return {
        configuration,
        files: this.readDirectory(WORKSPACE, SCRIPT_EXTENSIONS),
        options: {
          allowJs: true,
          esModuleInterop: true,
          jsx: compiler.JsxEmit.Preserve,
          module: compiler.ModuleKind.ESNext,
          moduleResolution: compiler.ModuleResolutionKind.Bundler,
          noEmit: true,
          strict: true,
          target: compiler.ScriptTarget.ESNext
        },
        references: [],
        errors: false
      }
    }
    if (this.read(configuration) === null) {
      throw new ConfigurationUnavailable()
    }
    return this.parseProject(configuration, (...search) => this.readDirectory(...search))
  }

  private parseProject(
    configuration: string,
    readDirectory: ts.ParseConfigHost['readDirectory']
  ): Project {
    const { compiler } = this
    const fileName = this.fileName(configuration)
    const { config, error } = compiler.readConfigFile(fileName, (name) => this.readInput(name))
    const parsed = compiler.parseJsonConfigFileContent(
      config ?? {},
      {
        useCaseSensitiveFileNames: true,
        fileExists: (name) => this.fileExists(name),
        readFile: (name) => this.readInput(name),
        directoryExists: (name) => this.isFolder(name),
        realpath: (name) => this.realpath(name),
        readDirectory
      },
      posix.dirname(fileName),
      // The project may target an older compiler; its settings still mean the same here.
      { noEmit: true, ignoreDeprecations: '6.0' },
      fileName
    )
    return {
      configuration,
      files: parsed.fileNames,
      options: parsed.options,
      references: (parsed.projectReferences ?? []).flatMap(
        (reference) => workspacePath(compiler.resolveProjectReferencePath(reference)) ?? []
      ),
      errors: !!error || parsed.errors.some(({ code }) => code !== NO_INPUTS_DIAGNOSTIC)
    }
  }

  private resolveImports(
    literals: readonly ts.StringLiteralLike[],
    from: string,
    redirect: ts.ResolvedProjectReference | undefined,
    options: ts.CompilerOptions,
    file: ts.SourceFile,
    reused: readonly ts.StringLiteralLike[] | undefined
  ): readonly ts.ResolvedModuleWithFailedLookupLocations[] {
    const { compiler } = this
    this.resolutionCache ??= compiler.createModuleResolutionCache(
      WORKSPACE,
      (name) => name,
      options
    )
    const cache = this.resolutionCache
    const kept = new Set(reused?.map((literal) => literal.text))
    const missing = new Set([...(this.unresolved.get(from) ?? [])].filter((name) => kept.has(name)))
    const resolved = literals.map((literal) => {
      const result = compiler.resolveModuleName(
        literal.text,
        from,
        options,
        {
          fileExists: (name) => this.fileExists(name),
          readFile: (name) => this.readInput(name),
          directoryExists: (name) => this.isFolder(name),
          getDirectories: (name) => this.entries(name).directories,
          realpath: (name) => this.realpath(name),
          getCurrentDirectory: () => WORKSPACE,
          useCaseSensitiveFileNames: true
        },
        cache,
        redirect,
        compiler.getModeForUsageLocation(file, literal, options)
      )
      if (!result.resolvedModule) {
        missing.add(literal.text)
      }
      return result
    })
    this.unresolved.set(from, missing)
    return resolved
  }

  private version(fileName: string): string {
    const path = insideWorkspace(fileName)
    if (path === null) {
      return this.libraries.has(posix.basename(fileName)) ? this.compiler.version : 'missing'
    }
    // A buffer never passes for the saved file, even when the text is the same.
    const digest = this.read(path)?.digest ?? 'missing'
    const buffer = this.buffers.get(path)
    return buffer ? `${buffer.version}:${digest}` : digest
  }

  private text(fileName: string): string | undefined {
    const path = insideWorkspace(fileName)
    if (path !== null) {
      return this.read(path)?.text
    }
    return posix.dirname(fileName) === LIBRARIES
      ? this.libraries.read(posix.basename(fileName))
      : undefined
  }

  private readInput(fileName: string): string | undefined {
    const text = this.text(fileName)
    if (workspacePath(fileName) !== null) {
      this.inputs.set(fileName, this.version(fileName))
    }
    return text
  }

  private fileExists(fileName: string): boolean {
    return this.text(fileName) !== undefined
  }

  private isFolder(fileName: string): boolean {
    const path = insideWorkspace(fileName)
    if (path === null) {
      return posix.normalize(fileName) === LIBRARIES
    }
    return (
      this.files.isFolder(path) ||
      [...this.buffers.keys()].some((buffer) => buffer.startsWith(`${path}/`))
    )
  }

  private entries(fileName: string): { files: string[]; directories: string[] } {
    const path = insideWorkspace(fileName)
    if (path === null) {
      return { files: [], directories: [] }
    }
    const { files, directories } = this.files.entries(path)
    const unsaved = [...this.buffers.keys()].filter(
      (buffer) => posix.dirname(buffer) === (path || '.')
    )
    return {
      files: [...new Set([...files, ...unsaved.map((buffer) => posix.basename(buffer))])],
      directories
    }
  }

  private realpath(fileName: string): string {
    const path = insideWorkspace(fileName)
    const real = path === null ? null : this.files.resolve(path)
    return real === null ? fileName : `${WORKSPACE}/${real}`
  }

  private readDirectory(...search: Parameters<TypescriptView['matchingFiles']>): string[] {
    return this.matchingFiles(...search).filter((name) => {
      const path = workspacePath(name)
      if (path === null || this.read(path)) {
        return path !== null
      }
      this.hasUnusableSource ||= this.files.isUnusable(path)
      return false
    })
  }

  private matchingFiles(
    folder: string,
    extensions: readonly string[],
    excludes?: readonly string[],
    includes?: readonly string[],
    depth?: number
  ): string[] {
    const { compiler } = this
    // Left out of the public types, and the reason typescript-api is pinned to one version.
    if (!('matchFiles' in compiler) || typeof compiler.matchFiles !== 'function') {
      throw new Error('unsupported_compiler')
    }
    const matched: unknown = compiler.matchFiles(
      folder,
      extensions,
      excludes,
      includes,
      true,
      WORKSPACE,
      depth,
      (name: string) => this.entries(name),
      (name: string) => this.realpath(name)
    )
    return Array.isArray(matched) ? matched.filter((name) => typeof name === 'string') : []
  }
}
