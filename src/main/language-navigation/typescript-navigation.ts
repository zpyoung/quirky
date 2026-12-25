import { existsSync } from 'node:fs'
import type ts from 'typescript-api'
import {
  LANGUAGE_NAVIGATION_LIMITS,
  type LanguageDiagnostic,
  type LanguageLocation,
  type LanguageOverlay
} from '../../shared/plugins/language-navigation'
import { bounded } from './bounded-items'
import type { CompilerLibraries } from './compiler-libraries'
import { ContainedWorkspaceFiles } from './contained-workspace-files'
import type {
  LanguageAnswer,
  LanguageQuestion,
  LanguageServerQuestion,
  LanguageSymbol,
  SourcePosition
} from './language-question'
import {
  ConfigurationUnavailable,
  TypescriptView,
  withoutWorkspaceRoot,
  workspacePath,
  type Compiler
} from './typescript-view'

const MAX_VIEWS = 3
const ANSWER_BYTES = 48 * 1024
const CANCELLATION_POLL_MS = 20

type Range = LanguageDiagnostic['range']

function shortened(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function rangeOf(file: ts.SourceFile, { start, length }: ts.TextSpan): Range {
  const from = file.getLineAndCharacterOfPosition(start)
  const to = file.getLineAndCharacterOfPosition(start + length)
  return {
    startLine: from.line + 1,
    startColumn: from.character + 1,
    endLine: to.line + 1,
    endColumn: to.character + 1
  }
}

function offsetOf(file: ts.SourceFile, { line, column }: SourcePosition): number | null {
  const starts = file.getLineStarts()
  const start = starts[line - 1]
  if (start === undefined) {
    return null
  }
  const offset = start + column - 1
  return offset <= (starts[line] ?? file.text.length + 1) - 1 ? offset : null
}

function packageOf(path: string): string {
  const [scope = '', name = ''] = path.slice(path.lastIndexOf('node_modules/') + 13).split('/')
  return scope.startsWith('@') ? `${scope}/${name}` : scope
}

/** Answers questions about one workspace. Buffers that differ never share a program. */
export class TypescriptNavigation {
  private readonly files: ContainedWorkspaceFiles
  private readonly views = new Map<string, TypescriptView>()
  private cancelPath = ''
  private polledAt = 0
  private cancelled = false

  constructor(
    private readonly compiler: Compiler,
    private readonly libraries: CompilerLibraries,
    root: string,
    private readonly configuration: string | null
  ) {
    this.files = new ContainedWorkspaceFiles(root)
  }

  answer({ sources, overlays, question, cancelPath }: LanguageServerQuestion): LanguageAnswer {
    this.cancelPath = cancelPath
    this.cancelled = false
    this.polledAt = 0
    if (sources) {
      this.files.list(sources)
    }
    this.files.begin()
    try {
      const answer = this.answerFrom(this.viewOf(this.configuration, overlays), question)
      return this.files.unchanged() ? answer : { status: 'stale' }
    } catch (error) {
      if (error instanceof this.compiler.OperationCanceledException) {
        return { status: 'cancelled' }
      }
      if (error instanceof ConfigurationUnavailable) {
        return { status: 'unavailable', reason: 'configuration_unavailable' }
      }
      throw error
    }
  }

  private isCancelled(): boolean {
    const now = performance.now()
    if (!this.cancelled && now - this.polledAt >= CANCELLATION_POLL_MS) {
      this.polledAt = now
      this.cancelled = existsSync(this.cancelPath)
    }
    return this.cancelled
  }

  private viewOf(
    configuration: string | null,
    overlays: readonly LanguageOverlay[]
  ): TypescriptView {
    const key = JSON.stringify([
      configuration,
      ...overlays
        .toSorted((left, right) => (left.relativePath < right.relativePath ? -1 : 1))
        .map(({ relativePath, version, content }) => [relativePath, version, content])
    ])
    const view =
      this.views.get(key) ??
      new TypescriptView(this.compiler, this.files, this.libraries, configuration, overlays, {
        isCancellationRequested: () => this.isCancelled()
      })
    // Reinserted, so the first key is always the one unused for longest.
    this.views.delete(key)
    this.views.set(key, view)
    return view
  }

  /** The view for a document, which is another one when the project file leaves it to a reference. */
  private viewFor(document: string, entry: TypescriptView): TypescriptView {
    const covering = entry.coveringConfiguration(document)
    const view =
      covering === entry.configurationName() ? entry : this.viewOf(covering, entry.overlays)
    // Counted apart, so a view that only names the project to use never costs another its program.
    for (const isLoaded of [true, false]) {
      const others = [...this.views].filter(
        ([, other]) => other !== view && other.isLoaded === isLoaded
      )
      for (const [oldest, unused] of others.slice(0, 1 - MAX_VIEWS)) {
        unused.dispose()
        this.views.delete(oldest)
      }
    }
    return view
  }

  private answerFrom(entry: TypescriptView, question: LanguageQuestion): LanguageAnswer {
    const { document, position, kind, limit } = question
    const text = entry.read(document.relativePath)
    if (!text) {
      return { status: 'unavailable', reason: 'document_unavailable' }
    }
    if (text.digest !== document.contentDigest) {
      return { status: 'stale' }
    }
    const view = this.viewFor(document.relativePath, entry)
    const program = view.programFor(document.relativePath)
    const file = program?.getSourceFile(view.fileName(document.relativePath))
    if (!program || !file) {
      return { status: 'unavailable', reason: 'document_unavailable' }
    }
    let locations: LanguageLocation[] = []
    let diagnostics: LanguageDiagnostic[] = []
    let symbol: LanguageSymbol | null = null
    if (kind === 'diagnostics') {
      diagnostics = this.diagnose(view, file)
    } else {
      const offset = position && offsetOf(file, position)
      if (offset === null) {
        return { status: 'unavailable', reason: 'position_unavailable' }
      }
      if (kind === 'symbol') {
        symbol = this.describe(view, file, offset)
      } else {
        locations = this.locate(view, program, kind, file.fileName, offset)
      }
    }
    const kept = bounded(locations, limit, ANSWER_BYTES)
    const found = bounded(diagnostics, limit, ANSWER_BYTES)
    const omitted = kept.omitted + found.omitted
    return {
      status: 'ok',
      generation: view.generationOf(program),
      configuration: view.configurationName(),
      ...(kind === 'symbol' ? { symbol } : {}),
      locations: kept.kept,
      diagnostics: found.kept,
      omitted,
      partial: [
        ...view.gaps(program, document.relativePath),
        ...(omitted > 0 ? (['result_limit'] as const) : [])
      ]
    }
  }

  private describe(
    { service }: TypescriptView,
    file: ts.SourceFile,
    offset: number
  ): LanguageSymbol | null {
    const info = service.getQuickInfoAtPosition(file.fileName, offset)
    const text = (parts: ts.SymbolDisplayPart[] | undefined) =>
      shortened(
        withoutWorkspaceRoot(this.compiler.displayPartsToString(parts)),
        LANGUAGE_NAVIGATION_LIMITS.messageCharacters
      )
    return info
      ? {
          kind: info.kind,
          signature: text(info.displayParts),
          documentation: text(info.documentation),
          range: rangeOf(file, info.textSpan)
        }
      : null
  }

  private diagnose(view: TypescriptView, file: ts.SourceFile): LanguageDiagnostic[] {
    const { compiler } = this
    const { fileName } = file
    const severities = {
      [compiler.DiagnosticCategory.Error]: 'error',
      [compiler.DiagnosticCategory.Warning]: 'warning',
      [compiler.DiagnosticCategory.Suggestion]: 'suggestion',
      [compiler.DiagnosticCategory.Message]: 'message'
    } as const
    return [
      ...view.service.getSyntacticDiagnostics(fileName),
      ...view.service.getSemanticDiagnostics(fileName)
    ].map(({ category, code, messageText, start = 0, length = 0 }) => ({
      severity: severities[category],
      code,
      message: shortened(
        withoutWorkspaceRoot(compiler.flattenDiagnosticMessageText(messageText, '\n')),
        LANGUAGE_NAVIGATION_LIMITS.messageCharacters
      ),
      range: rangeOf(file, { start, length })
    }))
  }

  private locate(
    view: TypescriptView,
    program: ts.Program,
    kind: 'definition' | 'references' | 'implementations',
    fileName: string,
    offset: number
  ): LanguageLocation[] {
    const { service } = view
    if (kind === 'references') {
      return distinct(
        (service.findReferences(fileName, offset) ?? []).flatMap(({ references }) =>
          references.map((entry) =>
            this.location(view, program, entry, { definition: entry.isDefinition === true })
          )
        )
      )
    }
    const found =
      kind === 'definition'
        ? service.getDefinitionAtPosition(fileName, offset)
        : service.getImplementationAtPosition(fileName, offset)
    return distinct(
      (found ?? []).map((entry) =>
        this.location(view, program, entry, {
          ...('name' in entry ? { name: entry.name } : {}),
          symbolKind: entry.kind
        })
      )
    )
  }

  private location(
    view: TypescriptView,
    program: ts.Program,
    { fileName, textSpan }: ts.DocumentSpan,
    detail: { name?: string; symbolKind?: string; definition?: boolean }
  ): LanguageLocation | null {
    const name =
      detail.name === undefined
        ? {}
        : {
            name: shortened(
              withoutWorkspaceRoot(detail.name),
              LANGUAGE_NAVIGATION_LIMITS.nameCharacters
            )
          }
    const path = workspacePath(fileName)
    if (path === null) {
      return { origin: 'standard_library', ...name }
    }
    if (path.split('/').includes('node_modules')) {
      return {
        origin: 'dependency',
        package: shortened(packageOf(path), LANGUAGE_NAVIGATION_LIMITS.nameCharacters),
        ...name
      }
    }
    const file = program.getSourceFile(fileName)
    const text = view.read(path)
    if (!file || !text) {
      return null
    }
    const overlay = view.overlay(path)
    return {
      origin: 'source',
      relativePath: path,
      contentDigest: text.digest,
      ...(overlay ? { overlayVersion: overlay.version } : {}),
      range: rangeOf(file, textSpan),
      ...name,
      ...(detail.symbolKind ? { symbolKind: detail.symbolKind } : {}),
      ...(detail.definition === undefined ? {} : { definition: detail.definition })
    }
  }
}

function distinct(locations: (LanguageLocation | null)[]): LanguageLocation[] {
  const seen = new Map<string, LanguageLocation>()
  for (const location of locations) {
    const key = JSON.stringify(location)
    if (location && !seen.has(key)) {
      seen.set(key, location)
    }
  }
  return [...seen.values()]
}
