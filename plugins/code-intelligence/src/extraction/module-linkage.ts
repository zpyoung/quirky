import type * as t from '@babel/types'
import type { DeclarationCollector } from './declaration-collector'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame } from './fact-recorder'
import type { Reference } from './module-facts'
import { patternNames } from './syntax-node'

function exportedName(node: t.Identifier | t.StringLiteral): string {
  return node.type === 'Identifier' ? node.name : node.value
}

/** The value at the end of `module.exports = exports = value`. */
export function assignedValue(node: t.Expression): t.Expression {
  return node.type === 'AssignmentExpression' ? assignedValue(node.right) : node
}

/** Records what a file imports and exports. */
export class ModuleLinkage {
  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader,
    private readonly declarations: DeclarationCollector
  ) {}

  /** Binds imported names, so it runs before any other statement is read. */
  imports(statements: readonly t.Statement[], frame: Frame): void {
    for (const node of statements) {
      if (node.type === 'ImportDeclaration') {
        this.importDeclaration(node, frame)
      } else if (node.type === 'TSImportEqualsDeclaration') {
        this.importEquals(node, frame)
      } else if (
        node.type === 'ExportNamedDeclaration' &&
        node.declaration?.type === 'TSImportEqualsDeclaration'
      ) {
        this.importEquals(node.declaration, frame)
      }
    }
  }

  /** Records exports once every declaration has its number. */
  exports(statements: readonly t.Statement[], frame: Frame): void {
    for (const node of statements) {
      switch (node.type) {
        case 'ExportAllDeclaration':
          this.recorder.facts.exports.push({
            kind: 'star',
            import: this.reexport(node, node.source, [])
          })
          break
        case 'ExportNamedDeclaration':
          this.namedExports(node, frame)
          break
        case 'ExportDefaultDeclaration':
          this.defaultExport(node, frame)
          break
        case 'TSExportAssignment':
          this.commonJsExport('=', node.expression, frame)
          break
        default:
          break
      }
    }
  }

  /** `=` replaces the whole module, any other name adds one export. */
  commonJsExport(name: string, value: t.Node, frame: Frame): void {
    this.recorder.facts.commonJs = true
    const label = name === '=' ? 'module.exports' : `exports.${name}`
    this.export(name, this.declarations.exportedValue(label, value, frame))
  }

  /** The export an assignment defines: `=` for all of `module.exports`, otherwise a name. */
  assignedExport(node: t.Node, frame: Frame): string | null {
    if (node.type !== 'MemberExpression') {
      return null
    }
    const target = this.reader.read(node, frame)
    if (target.to !== 'global') {
      return null
    }
    const [root, first, second, ...rest] = target.members
    if (root === 'module' && first === 'exports') {
      return rest.length > 0 ? null : (second ?? '=')
    }
    return root === 'exports' && second === undefined ? (first ?? null) : null
  }

  private importDeclaration(node: t.ImportDeclaration, { scope, owner }: Frame): void {
    const wholeType = node.importKind === 'type'
    const names = node.specifiers.map((specifier) => ({
      imported:
        specifier.type === 'ImportSpecifier'
          ? exportedName(specifier.imported)
          : specifier.type === 'ImportDefaultSpecifier'
            ? 'default'
            : '*',
      local: specifier.local.name,
      type:
        wholeType || (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type')
          ? (true as const)
          : undefined
    }))
    const kind =
      wholeType || (names.length > 0 && names.every(({ type }) => type)) ? 'type' : 'static'
    const index = this.reader.import(node, { specifier: node.source.value, kind, owner, names })
    for (const { imported, local } of names) {
      scope.bind(local, {
        to: 'import',
        import: index,
        members: imported === '*' ? [] : [imported]
      })
    }
  }

  private importEquals(node: t.TSImportEqualsDeclaration, frame: Frame): void {
    const { moduleReference, id } = node
    if (moduleReference.type === 'TSExternalModuleReference') {
      const index = this.reader.import(node, {
        specifier: moduleReference.expression.value,
        kind: node.importKind === 'type' ? 'type' : 'require',
        owner: frame.owner,
        names: [{ imported: '*', local: id.name }]
      })
      frame.scope.bind(id.name, { to: 'import', import: index, members: [] })
    }
  }

  private reexport(
    node: t.ExportAllDeclaration | t.ExportNamedDeclaration,
    source: t.StringLiteral,
    names: { imported: string; local: string; type?: true }[]
  ): number {
    return this.reader.import(node, {
      specifier: source.value,
      kind: node.exportKind === 'type' ? 'type' : 'reexport',
      owner: null,
      names
    })
  }

  private namedExports(node: t.ExportNamedDeclaration, frame: Frame): void {
    const { source, declaration } = node
    if (source) {
      const names = node.specifiers.map((specifier) => ({
        imported: specifier.type === 'ExportSpecifier' ? exportedName(specifier.local) : '*',
        local: exportedName(specifier.exported)
      }))
      const index = this.reexport(node, source, names)
      for (const { imported, local } of names) {
        const members = imported === '*' ? [] : [imported]
        this.export(local, { to: 'import', import: index, members })
      }
      return
    }
    for (const specifier of node.specifiers) {
      if (specifier.type === 'ExportSpecifier') {
        this.localExport(exportedName(specifier.exported), exportedName(specifier.local), frame)
      }
    }
    for (const name of declaration ? this.declaredNames(declaration) : []) {
      this.localExport(name, name, frame)
    }
  }

  private defaultExport({ declaration }: t.ExportDefaultDeclaration, frame: Frame): void {
    switch (declaration.type) {
      case 'FunctionDeclaration':
      case 'TSDeclareFunction':
      case 'ClassDeclaration':
        this.localExport('default', declaration.id?.name ?? 'default', frame)
        return
      case 'TSInterfaceDeclaration':
        this.localExport('default', declaration.id.name, frame)
        return
      default:
        if (declaration.type === 'Identifier') {
          this.localExport('default', declaration.name, frame)
          return
        }
        this.export('default', this.declarations.exportedValue('default', declaration, frame))
    }
  }

  private localExport(exported: string, local: string, frame: Frame): void {
    const symbols = this.declarations.moduleNames.get(local)
    if (symbols) {
      this.recorder.facts.exports.push({ kind: 'symbols', name: exported, symbols: [...symbols] })
      return
    }
    const target = frame.scope.find(local)?.binding.target
    this.export(exported, target ?? { to: 'global', members: [local] })
  }

  private export(name: string, target: Reference): void {
    this.recorder.facts.exports.push(
      target.to === 'symbol' && target.members.length === 0
        ? { kind: 'symbols', name, symbols: [target.symbol] }
        : { kind: 'reference', name, target }
    )
  }

  private declaredNames(node: t.Declaration): string[] {
    switch (node.type) {
      case 'VariableDeclaration':
        return node.declarations.flatMap(({ id }) => patternNames(id))
      case 'TSModuleDeclaration': {
        let { id } = node
        while (id.type === 'TSQualifiedName') {
          id = id.left
        }
        return id.type === 'Identifier' ? [id.name] : []
      }
      default:
        return 'id' in node && node.id?.type === 'Identifier' ? [node.id.name] : []
    }
  }
}
