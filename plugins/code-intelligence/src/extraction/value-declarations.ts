import type * as t from '@babel/types'
import { shortDigest } from '../content-digest'
import {
  classSignature,
  functionSignature,
  memberModifiers,
  valueSignature
} from './declaration-signature'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame, NewSymbol } from './fact-recorder'
import type { Reference, SymbolKind } from './module-facts'
import { functionDigest } from './runtime-code'
import { signatureDigest } from './source-text'
import { isFunctionNode, keyName, withoutAssertions } from './syntax-node'

type ClassMember = t.ClassBody['body'][number]
type ClassMethodNode = t.ClassMethod | t.ClassPrivateMethod | t.TSDeclareMethod
type ClassFieldNode = t.ClassProperty | t.ClassPrivateProperty | t.ClassAccessorProperty

function isMethodNode(node: ClassMember): node is ClassMethodNode {
  return (
    node.type === 'ClassMethod' ||
    node.type === 'ClassPrivateMethod' ||
    node.type === 'TSDeclareMethod'
  )
}

function isFieldNode(node: ClassMember): node is ClassFieldNode {
  return (
    node.type === 'ClassProperty' ||
    node.type === 'ClassPrivateProperty' ||
    node.type === 'ClassAccessorProperty'
  )
}

const METHOD_KINDS = {
  constructor: 'constructor',
  get: 'getter',
  set: 'setter',
  method: 'method'
} as const satisfies Record<string, SymbolKind>

function isNameOrMember(node: t.Node): boolean {
  return node.type === 'Identifier'
    ? node.name !== 'undefined'
    : node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
}

/** Whether an object has anything to call or follow. Plain tables would only add noise. */
export function hasReachableMember(node: t.ObjectExpression): boolean {
  return node.properties.some((property) => {
    if (property.type !== 'ObjectProperty') {
      return property.type === 'ObjectMethod'
    }
    const value = withoutAssertions(property.value)
    return (
      isFunctionNode(value) ||
      isNameOrMember(value) ||
      (value.type === 'ObjectExpression' && hasReachableMember(value))
    )
  })
}

/** Numbers classes, objects and named functions, and follows the names their members hold. */
export class ValueDeclarations {
  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader
  ) {}

  /** Numbers a value under a name, with its members when it is a class or an object. */
  declare(
    at: Pick<NewSymbol, 'name' | 'parent' | 'member' | 'static' | 'sealed'>,
    node: t.Node,
    value: t.Node | null,
    signature?: string[]
  ): number {
    const { recorder } = this
    if (value?.type === 'ClassExpression') {
      return this.classLike(at, value)
    }
    const visible = signature ?? (value ? valueSignature(recorder.source, value) : [])
    const base = { ...at, node, signature: signatureDigest(visible) }
    if (value && isFunctionNode(value)) {
      const kind = at.member === undefined ? 'function' : 'method'
      const symbol = recorder.symbol({
        ...base,
        kind,
        code: functionDigest(value),
        async: value.async || undefined
      })
      this.reader.symbols.set(value, symbol)
      return symbol
    }
    if (value?.type === 'ObjectExpression') {
      const symbol = recorder.symbol({ ...base, kind: 'object' })
      this.reader.symbols.set(value, symbol)
      this.objectMembers(symbol, value)
      return symbol
    }
    return recorder.symbol({ ...base, kind: at.member === undefined ? 'variable' : 'property' })
  }

  private objectMembers(parent: number, node: t.ObjectExpression): void {
    for (const property of node.properties) {
      if (property.type === 'SpreadElement') {
        continue
      }
      const member = keyName(property.key, property.computed)
      if (member === null) {
        continue
      }
      const at = { name: `${this.recorder.nameOf(parent)}.${member}`, parent, member }
      if (property.type === 'ObjectMethod') {
        const { source } = this.recorder
        const symbol = this.recorder.symbol({
          ...at,
          kind: METHOD_KINDS[property.kind],
          node: property,
          code: functionDigest(property),
          async: property.async || undefined,
          signature: signatureDigest(functionSignature(source, property))
        })
        this.reader.symbols.set(property, symbol)
        continue
      }
      const value = withoutAssertions(property.value)
      if (
        isFunctionNode(value) ||
        isNameOrMember(value) ||
        (value.type === 'ObjectExpression' && hasReachableMember(value))
      ) {
        this.reader.symbols.set(property, this.declare(at, property, value))
      }
    }
  }

  /** Follows what a value names, once every name around it is bound. */
  follow(symbol: number, value: t.Node, frame: Frame): void {
    if (value.type === 'ClassExpression') {
      this.followClass(value, frame)
      return
    }
    if (value.type === 'ObjectExpression') {
      for (const property of value.properties) {
        const member = this.reader.symbols.get(property)
        if (member !== undefined && property.type === 'ObjectProperty') {
          this.follow(member, withoutAssertions(property.value), frame)
        }
      }
      return
    }
    if (isFunctionNode(value)) {
      return
    }
    const target = this.reader.read(value, frame)
    if (target.to !== 'dynamic' && !(target.to === 'symbol' && target.symbol === symbol)) {
      this.recorder.facts.symbols[symbol]!.alias = target
    }
  }

  classLike(at: Pick<NewSymbol, 'name' | 'parent' | 'member'>, node: t.Class): number {
    const { source } = this.recorder
    const symbol = this.recorder.symbol({
      ...at,
      kind: 'class',
      node,
      signature: signatureDigest(classSignature(source, node))
    })
    this.reader.symbols.set(node, symbol)
    this.classMethods(symbol, node.body.body.filter(isMethodNode))
    for (const member of node.body.body.filter(isFieldNode)) {
      this.classField(symbol, member)
    }
    return symbol
  }

  private classMethods(parent: number, methods: readonly ClassMethodNode[]): void {
    const { source } = this.recorder
    const groups = Map.groupBy(methods, (node) => {
      const key = keyName(node.key, 'computed' in node && node.computed === true)
      // Two computed keys can't be told apart, so each stays on its own.
      return key === null ? node : `${node.static ? 'static ' : ''}${node.kind} ${key}`
    })
    for (const nodes of groups.values()) {
      const overloads = nodes.filter((node) => node.type === 'TSDeclareMethod')
      const body = nodes.find((node) => node.type !== 'TSDeclareMethod')
      const node = body ?? nodes[0]!
      const member = keyName(node.key, 'computed' in node && node.computed === true) ?? undefined
      const symbol = this.recorder.symbol({
        name: `${this.recorder.nameOf(parent)}.${member ?? '@computed'}`,
        kind: METHOD_KINDS[node.kind ?? 'method'],
        parent,
        member,
        node,
        static: node.static || undefined,
        sealed: this.isSealed(node) || undefined,
        ...(body ? { code: functionDigest(body) } : {}),
        async: body?.async || undefined,
        signature: signatureDigest([
          memberModifiers(node),
          ...(overloads.length > 0 ? overloads : nodes).flatMap((one) =>
            functionSignature(source, one)
          )
        ]),
        digest: shortDigest(nodes.map((one) => source.slice(one)).join('\n'))
      })
      if (body) {
        this.reader.symbols.set(body, symbol)
        if (body.kind === 'constructor') {
          this.parameterProperties(parent, body)
        }
      }
    }
  }

  private isSealed(node: ClassMethodNode | ClassFieldNode | t.TSParameterProperty): boolean {
    return (
      ('key' in node && node.key.type === 'PrivateName') ||
      ('accessibility' in node && node.accessibility === 'private')
    )
  }

  private parameterProperties(
    parent: number,
    { params }: t.ClassMethod | t.ClassPrivateMethod
  ): void {
    for (const node of params) {
      if (node.type !== 'TSParameterProperty') {
        continue
      }
      const { parameter } = node
      const name = parameter.type === 'Identifier' ? parameter : parameter.left
      if (name.type === 'Identifier') {
        this.recorder.symbol({
          name: `${this.recorder.nameOf(parent)}.${name.name}`,
          kind: 'property',
          parent,
          member: name.name,
          node,
          sealed: this.isSealed(node) || undefined,
          signature: signatureDigest([memberModifiers(node), this.recorder.source.sliceCode(name)])
        })
      }
    }
  }

  private classField(parent: number, node: ClassFieldNode): void {
    const member = keyName(node.key, 'computed' in node && node.computed === true)
    if (member === null) {
      return
    }
    const annotation = 'typeAnnotation' in node ? node.typeAnnotation : null
    const value = node.value ? withoutAssertions(node.value) : null
    const { source } = this.recorder
    const symbol = this.declare(
      {
        name: `${this.recorder.nameOf(parent)}.${member}`,
        parent,
        member,
        static: node.static || undefined,
        sealed: this.isSealed(node) || undefined
      },
      node,
      value,
      [
        memberModifiers(node),
        ...(annotation
          ? [source.sliceCode(annotation)]
          : value
            ? valueSignature(source, value)
            : [])
      ]
    )
    this.reader.symbols.set(node, symbol)
  }

  followClass(node: t.Class, frame: Frame): void {
    const symbol = this.reader.symbols.get(node)
    if (symbol === undefined) {
      return
    }
    if (node.superClass) {
      const base = this.reader.read(node.superClass, frame)
      this.recorder.facts.symbols[symbol]!.base = base
    }
    for (const member of node.body.body) {
      const field = isFieldNode(member) ? this.reader.symbols.get(member) : undefined
      if (field !== undefined && isFieldNode(member) && member.value) {
        const self: Frame = { ...frame, self: this.instanceOf(symbol, member.static === true) }
        this.follow(field, withoutAssertions(member.value), self)
      }
    }
  }

  /** What `this` means inside a member of a class or an object. */
  instanceOf(parent: number, isStatic: boolean): Reference {
    const instance = this.recorder.kindOf(parent) === 'class' && !isStatic
    return { to: 'symbol', symbol: parent, members: [], ...(instance ? { instance } : {}) }
  }
}
