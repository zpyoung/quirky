import type * as t from '@babel/types'
import { shortDigest } from '../content-digest'
import { functionSignature, variableSignature } from './declaration-signature'
import { patternBindings, type ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame, NewSymbol } from './fact-recorder'
import { withMembers, type Reference } from './module-facts'
import { functionDigest } from './runtime-code'
import { signatureDigest } from './source-text'
import { isFunctionNode, keyName, withoutAssertions, type FunctionNode } from './syntax-node'
import { hasReachableMember, type ValueDeclarations } from './value-declarations'

/** `lasting` names belong to a module or namespace, so other code can reach them. */
type Place = { parent: number | null; lasting: boolean }

type FunctionDeclarationNode = t.FunctionDeclaration | t.TSDeclareFunction

/** The declaration in an `export` statement, or the statement itself. */
function declarationIn(statement: t.Statement): t.Node {
  return (statement.type === 'ExportNamedDeclaration' ||
    statement.type === 'ExportDefaultDeclaration') &&
    statement.declaration
    ? statement.declaration
    : statement
}

/** Numbers the declarations of one block and binds their names before any of its code is read. */
export class DeclarationCollector {
  /** Declarations other modules can import, by local name. One name can have several. */
  readonly moduleNames = new Map<string, number[]>()

  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader,
    private readonly values: ValueDeclarations
  ) {}

  declare(statements: readonly t.Statement[], frame: Frame, place: Place): void {
    const functions = new Map<string, FunctionDeclarationNode[]>()
    const declarations = statements.map(declarationIn)
    for (const node of declarations) {
      if (node.type === 'FunctionDeclaration' || node.type === 'TSDeclareFunction') {
        const name = node.id?.name ?? 'default'
        functions.set(name, [...(functions.get(name) ?? []), node])
      }
    }
    const variables: { node: t.VariableDeclarator; constant: boolean }[] = []
    for (const node of declarations) {
      switch (node.type) {
        case 'FunctionDeclaration':
        case 'TSDeclareFunction': {
          const name = node.id?.name ?? 'default'
          const group = functions.get(name)
          if (group) {
            functions.delete(name)
            this.bind(name, this.functionGroup(name, group, frame, place), frame, place)
          }
          break
        }
        case 'ClassDeclaration': {
          const name = node.id?.name ?? 'default'
          this.bind(name, this.values.classLike(this.named(name, frame, place), node), frame, place)
          break
        }
        case 'VariableDeclaration':
          for (const declarator of node.declarations) {
            variables.push({
              node: declarator,
              constant: node.kind !== 'let' && node.kind !== 'var'
            })
            this.variable(declarator, frame, place)
          }
          break
        case 'TSEnumDeclaration':
          this.bind(node.id.name, this.enumeration(node, frame, place), frame, place)
          break
        case 'TSModuleDeclaration':
          this.namespace(node, frame, place)
          break
        case 'TSInterfaceDeclaration':
        case 'TSTypeAliasDeclaration': {
          const symbol = this.recorder.symbol({
            ...this.named(node.id.name, frame, place),
            kind: node.type === 'TSInterfaceDeclaration' ? 'interface' : 'type',
            node,
            signature: signatureDigest([this.recorder.source.sliceCode(node)])
          })
          this.export(node.id.name, symbol, place)
          break
        }
        default:
          break
      }
    }
    // Names are all bound by now, so an alias can point at a declaration further down.
    for (const { node, constant } of variables) {
      this.variableTargets(node, constant, frame, place)
    }
    for (const node of declarations) {
      if (node.type === 'ClassDeclaration') {
        this.values.followClass(node, frame)
      }
    }
  }

  /** A function written inline, such as an argument or a returned closure. */
  callback(node: FunctionNode, frame: Frame, label: string, member?: string): number {
    const known = this.reader.symbols.get(node)
    if (known !== undefined) {
      return known
    }
    const { source } = this.recorder
    const symbol = this.recorder.symbol({
      name: this.nested(label, frame),
      kind: 'callback',
      member,
      node,
      code: functionDigest(node),
      async: node.async || undefined,
      signature: signatureDigest(functionSignature(source, node))
    })
    this.reader.symbols.set(node, symbol)
    return symbol
  }

  /** A class written inside an expression. */
  classExpression(node: t.ClassExpression, frame: Frame): number {
    const known = this.reader.symbols.get(node)
    if (known !== undefined) {
      return known
    }
    const symbol = this.values.classLike(
      { name: this.nested(node.id?.name ?? '@class', frame), parent: null },
      node
    )
    this.values.followClass(node, frame)
    return symbol
  }

  /** The value of `export default …`, `export = …` or an assignment to `module.exports`. */
  exportedValue(label: string, expression: t.Node, frame: Frame): Reference {
    const node = withoutAssertions(expression)
    const known = this.reader.symbols.get(node)
    if (known !== undefined) {
      return this.reader.symbol(known)
    }
    const target = this.reader.read(node, frame)
    if (target.to !== 'dynamic') {
      return target
    }
    const symbol = this.values.declare({ name: label, parent: null }, node, node)
    this.values.follow(symbol, node, frame)
    return this.reader.symbol(symbol)
  }

  private nested(name: string, { owner }: Frame): string {
    return owner === null ? name : `${this.recorder.nameOf(owner)}>${name}`
  }

  private named(
    name: string,
    frame: Frame,
    { parent }: Place
  ): Pick<NewSymbol, 'name' | 'parent' | 'member'> {
    return parent === null
      ? { name: this.nested(name, frame), parent }
      : { name: `${this.recorder.nameOf(parent)}.${name}`, parent, member: name }
  }

  private isPlaced(symbol: number, name: string, frame: Frame, place: Place): boolean {
    return this.recorder.nameOf(symbol) === this.named(name, frame, place).name
  }

  private export(name: string, symbol: number, { parent, lasting }: Place): void {
    if (lasting && parent === null) {
      this.moduleNames.set(name, [...(this.moduleNames.get(name) ?? []), symbol])
    }
  }

  private bind(name: string, symbol: number, { scope }: Frame, place: Place): void {
    scope.bind(name, this.reader.symbol(symbol))
    this.export(name, symbol, place)
  }

  private functionGroup(
    name: string,
    nodes: readonly FunctionDeclarationNode[],
    frame: Frame,
    place: Place
  ): number {
    const { source } = this.recorder
    const overloads = nodes.filter((node) => node.type === 'TSDeclareFunction')
    const body = nodes.find((node) => node.type === 'FunctionDeclaration')
    const node = body ?? nodes[0]!
    const symbol = this.recorder.symbol({
      ...this.named(name, frame, place),
      kind: 'function',
      node,
      ...(body ? { code: functionDigest(body) } : {}),
      async: body?.async || undefined,
      // Callers never see the signature of an implementation that has overloads.
      signature: signatureDigest(
        (overloads.length > 0 ? overloads : nodes).flatMap((one) => functionSignature(source, one))
      ),
      digest: shortDigest(nodes.map((one) => source.slice(one)).join('\n'))
    })
    if (body) {
      this.reader.symbols.set(body, symbol)
    }
    return symbol
  }

  private enumeration(node: t.TSEnumDeclaration, frame: Frame, place: Place): number {
    const { recorder } = this
    const signature = signatureDigest([recorder.source.sliceCode(node)])
    const symbol = recorder.symbol({
      ...this.named(node.id.name, frame, place),
      kind: 'enum',
      node,
      signature
    })
    for (const member of node.body.members) {
      const key = keyName(member.id, false)
      if (key !== null) {
        recorder.symbol({
          name: `${recorder.nameOf(symbol)}.${key}`,
          member: key,
          parent: symbol,
          kind: 'enum_member',
          node: member,
          signature: signatureDigest([recorder.source.sliceCode(member)])
        })
      }
    }
    return symbol
  }

  private namespace(node: t.TSModuleDeclaration, frame: Frame, place: Place): void {
    // `declare module 'x'` and `declare global` describe other code, not this module.
    if (node.kind === 'global') {
      return
    }
    const names: string[] = []
    for (let id: t.Node = node.id; ; id = id.left) {
      if (id.type === 'Identifier') {
        names.unshift(id.name)
        break
      }
      if (id.type !== 'TSQualifiedName') {
        return
      }
      names.unshift(id.right.name)
    }
    let at = place
    for (const name of names) {
      const symbol = this.recorder.symbol({
        ...this.named(name, frame, at),
        kind: 'namespace',
        node,
        signature: null
      })
      if (at === place) {
        const merged = frame.scope.find(name)?.binding.target
        // A namespace adds to a function or class of the same name, which the name still means.
        if (merged?.to === 'symbol' && this.isPlaced(merged.symbol, name, frame, place)) {
          this.export(name, symbol, place)
        } else {
          this.bind(name, symbol, frame, place)
        }
      }
      at = { parent: symbol, lasting: true }
    }
    this.reader.symbols.set(node, at.parent!)
  }

  private variable(node: t.VariableDeclarator, frame: Frame, place: Place): void {
    if (node.id.type === 'Identifier') {
      const { name } = node.id
      const value = node.init ? withoutAssertions(node.init) : null
      const named =
        value !== null &&
        (isFunctionNode(value) ||
          value.type === 'ClassExpression' ||
          (value.type === 'ObjectExpression' && hasReachableMember(value)))
      if (named || place.lasting) {
        const at = this.named(name, frame, place)
        this.bind(
          name,
          this.values.declare(at, node, value, variableSignature(this.recorder.source, node)),
          frame,
          place
        )
        return
      }
    }
    for (const { name } of patternBindings(node.id)) {
      if (!place.lasting) {
        frame.scope.bind(name, null)
        continue
      }
      const symbol = this.recorder.symbol({
        ...this.named(name, frame, place),
        kind: 'variable',
        node,
        signature: signatureDigest(variableSignature(this.recorder.source, node))
      })
      this.bind(name, symbol, frame, place)
    }
  }

  private variableTargets(
    node: t.VariableDeclarator,
    constant: boolean,
    frame: Frame,
    { lasting }: Place
  ): void {
    if (!node.init) {
      return
    }
    const value = withoutAssertions(node.init)
    const bound =
      node.id.type === 'Identifier' ? frame.scope.find(node.id.name)?.binding.target : null
    if (bound?.to === 'symbol') {
      this.values.follow(bound.symbol, value, frame)
      return
    }
    const target = this.reader.read(value, frame)
    if (target.to === 'dynamic') {
      return
    }
    for (const { name, members } of patternBindings(node.id)) {
      const alias = members && withMembers(target, members)
      if (!alias || alias.to === 'dynamic') {
        continue
      }
      if (!lasting) {
        // A name that can be assigned again stands for its value only for a while.
        if (constant) {
          frame.scope.bind(name, alias)
        }
        continue
      }
      const symbol = frame.scope.find(name)?.binding.target
      if (symbol?.to === 'symbol') {
        this.recorder.facts.symbols[symbol.symbol]!.alias = alias
      }
    }
  }
}
