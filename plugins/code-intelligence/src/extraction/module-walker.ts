import type * as t from '@babel/types'
import { calleeLabel, inlineFunctions, passedNames } from './call-arguments'
import type { DeclarationCollector } from './declaration-collector'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame } from './fact-recorder'
import type { HandoffRecorder } from './handoff-recorder'
import { LexicalScope } from './lexical-scope'
import type { CallFact } from './module-facts'
import { assignedValue, type ModuleLinkage } from './module-linkage'
import {
  childNodes,
  hoistedNames,
  isFunctionNode,
  objectMember,
  patternNames,
  withoutAssertions,
  type FunctionNode
} from './syntax-node'
import { recordTest } from './test-block'
import type { ValueDeclarations } from './value-declarations'
import type { WriteEffects } from './write-effects'

type AnyCall = t.CallExpression | t.OptionalCallExpression | t.NewExpression
/** Reads a file's code in evaluation order and records what each function does. */
export class ModuleWalker {
  private runs = 0

  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader,
    private readonly values: ValueDeclarations,
    private readonly declarations: DeclarationCollector,
    private readonly linkage: ModuleLinkage,
    private readonly effects: WriteEffects,
    private readonly handoffs: HandoffRecorder
  ) {}

  program({ body }: t.Program): void {
    const scope = new LexicalScope(null, this.runs++)
    const frame: Frame = { scope, owner: null, region: null, self: null }
    scope.bindLocals(body.flatMap(hoistedNames))
    this.linkage.imports(body, frame)
    this.declarations.declare(body, frame, { parent: null, lasting: true })
    this.linkage.exports(body, frame)
    this.each(body, frame)
    this.handoffs.finish()
  }

  private each(nodes: readonly (t.Node | null | undefined)[], frame: Frame): void {
    for (const node of nodes) {
      if (node) {
        this.visit(node, frame)
      }
    }
  }

  private block(statements: readonly t.Statement[], frame: Frame): void {
    const inner = { ...frame, scope: new LexicalScope(frame.scope, frame.scope.run) }
    this.declarations.declare(statements, inner, { parent: null, lasting: false })
    this.each(statements, inner)
  }

  private visit(node: t.Node, frame: Frame): void {
    if (isFunctionNode(node)) {
      this.function(node, frame, '@function', objectMember(node))
      return
    }
    switch (node.type) {
      case 'ImportDeclaration':
      case 'TSImportEqualsDeclaration':
      case 'ExportAllDeclaration':
      case 'Identifier':
        return
      case 'ExportNamedDeclaration':
        this.each([node.declaration], frame)
        return
      case 'BlockStatement':
        this.block(node.body, frame)
        return
      case 'ClassDeclaration':
      case 'ClassExpression':
        this.class(node, frame)
        return
      case 'TSModuleDeclaration':
        this.namespace(node, frame)
        return
      case 'VariableDeclarator':
        this.pattern(node.id, frame)
        this.each([node.init], frame)
        this.handoffs.constant(node, frame)
        return
      case 'ObjectProperty': {
        if (node.computed) {
          this.visit(node.key, frame)
        }
        const value = withoutAssertions(node.value)
        if (isFunctionNode(value)) {
          this.function(value, frame, '@function', objectMember(node))
        } else {
          this.visit(node.value, frame)
        }
        return
      }
      case 'IfStatement':
      case 'ConditionalExpression':
        this.recorder.keepIfUsed(() => {
          this.visit(node.test, frame)
          const kind = node.type === 'IfStatement' ? 'if' : 'ternary'
          const guard = this.recorder.guard(kind, frame, node.test)
          this.branch('true', frame, node.consequent, guard)
          this.branch('false', frame, node.alternate, guard)
        })
        return
      case 'LogicalExpression':
        this.visit(node.left, frame)
        this.recorder.keepIfUsed(() => this.logical(node.operator, node, frame))
        return
      case 'SwitchStatement':
        this.switch(node, frame)
        return
      case 'ForStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
        this.loop(node, frame)
        return
      case 'ForInStatement':
      case 'ForOfStatement':
        this.iteration(node, frame)
        return
      case 'TryStatement':
        this.visit(node.block, this.recorder.region('try', frame, node.block))
        if (node.handler) {
          const inner = this.recorder.region('catch', frame, node.handler)
          const scope = new LexicalScope(frame.scope, frame.scope.run)
          scope.bindLocals(node.handler.param ? patternNames(node.handler.param) : [])
          this.visit(node.handler.body, { ...inner, scope })
        }
        if (node.finalizer) {
          this.visit(node.finalizer, this.recorder.region('finally', frame, node.finalizer))
        }
        return
      case 'ReturnStatement':
      case 'ThrowStatement':
        this.each([node.argument], frame)
        this.exit(node.type === 'ReturnStatement' ? 'return' : 'throw', node, node.argument, frame)
        return
      case 'CallExpression':
      case 'OptionalCallExpression':
      case 'NewExpression':
        this.call(node, frame)
        return
      case 'ImportExpression':
        this.visit(node.source, frame)
        this.reader.loadedModule(node, frame)
        return
      case 'TaggedTemplateExpression':
        this.callee(node.tag, frame)
        this.each(node.quasi.expressions, frame)
        this.recordCall({ kind: 'tag', node, callee: node.tag, functions: [], passes: [] }, frame)
        return
      case 'JSXElement':
        this.element(node, frame)
        return
      case 'AssignmentExpression':
        this.assignment(node, frame)
        return
      case 'UpdateExpression':
        this.pattern(node.argument, frame)
        this.effects.write(node.argument, node, frame)
        return
      case 'UnaryExpression':
        this.visit(node.argument, frame)
        if (node.operator === 'delete') {
          this.effects.effect('delete', this.reader.read(node.argument, frame), node, frame)
        }
        return
      case 'AwaitExpression':
      case 'YieldExpression': {
        this.each([node.argument], frame)
        const target = node.argument ? this.reader.read(node.argument, frame) : null
        const known = target?.to === 'dynamic' && target.reason === 'expression' ? null : target
        this.effects.effect(node.type === 'AwaitExpression' ? 'await' : 'yield', known, node, frame)
        return
      }
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        this.callee(node, frame)
        return
      default:
        this.each(childNodes(node), frame)
    }
  }

  private branch(
    kind: 'true' | 'false',
    frame: Frame,
    node: t.Node | null | undefined,
    guard: number
  ): void {
    if (node) {
      this.visit(node, this.recorder.region(kind, frame, node, guard))
    }
  }

  /** The right side of `&&`, `||` and `??`, which only runs for some values of the left. */
  private logical(
    operator: string,
    { left, right }: { left: t.Node; right: t.Node },
    frame: Frame,
    then?: (inner: Frame) => void
  ): void {
    const guard = this.recorder.guard('logical', frame, left)
    const kind = operator.startsWith('&&')
      ? 'true'
      : operator.startsWith('||')
        ? 'false'
        : 'nullish'
    const inner = this.recorder.region(kind, frame, right, guard)
    this.visit(right, inner)
    then?.(inner)
  }

  private switch(node: t.SwitchStatement, outer: Frame): void {
    this.visit(node.discriminant, outer)
    const guard = this.recorder.guard('switch', outer, node.discriminant)
    const frame = { ...outer, scope: new LexicalScope(outer.scope, outer.scope.run) }
    this.declarations.declare(
      node.cases.flatMap(({ consequent }) => consequent),
      frame,
      { parent: null, lasting: false }
    )
    for (const one of node.cases) {
      if (one.test) {
        this.visit(one.test, frame)
      }
      const inner = one.test
        ? this.recorder.region('case', frame, one, this.recorder.guard('case', frame, one.test))
        : this.recorder.region('default', frame, one, guard)
      this.each(one.consequent, inner)
    }
  }

  private loop(node: t.ForStatement | t.WhileStatement | t.DoWhileStatement, outer: Frame): void {
    const frame = { ...outer, scope: new LexicalScope(outer.scope, outer.scope.run) }
    if (node.type === 'ForStatement' && node.init) {
      this.loopVariables(node.init, frame)
      this.visit(node.init, frame)
    }
    if (node.test && node.type !== 'DoWhileStatement') {
      this.visit(node.test, frame)
    }
    const guard = node.test ? this.recorder.guard('loop', frame, node.test) : null
    const inner = this.recorder.region('loop', frame, node.body, guard)
    this.visit(node.body, inner)
    if (node.type === 'ForStatement') {
      this.each([node.update], inner)
    } else if (node.type === 'DoWhileStatement') {
      this.visit(node.test, inner)
    }
  }

  private iteration(node: t.ForInStatement | t.ForOfStatement, outer: Frame): void {
    this.visit(node.right, outer)
    const guard = this.recorder.guard('loop', outer, node.right)
    const scope = new LexicalScope(outer.scope, outer.scope.run)
    const inner = this.recorder.region('loop', { ...outer, scope }, node.body, guard)
    if (node.type === 'ForOfStatement' && node.await) {
      this.effects.effect('await', null, node.right, inner)
    }
    if (node.left.type === 'VariableDeclaration') {
      this.loopVariables(node.left, inner)
    } else {
      this.effects.write(node.left, node.left, inner)
    }
    this.visit(node.body, inner)
  }

  private loopVariables(node: t.Node, { scope }: Frame): void {
    if (node.type === 'VariableDeclaration') {
      for (const { id } of node.declarations) {
        for (const name of patternNames(id)) {
          scope.bind(name, null)
        }
      }
    }
  }

  private function(node: FunctionNode, frame: Frame, label: string, member?: string): void {
    const owner = this.declarations.callback(node, frame, member ? `@${member}` : label, member)
    const { parent, static: isStatic } = this.recorder.facts.symbols[owner]!
    const scope = new LexicalScope(frame.scope, this.runs++)
    if (node.type === 'FunctionExpression' && node.id) {
      scope.bind(node.id.name, this.reader.symbol(owner))
    }
    scope.bindLocals(node.params.flatMap(patternNames))
    this.handoffs.parameters(owner, node, scope)
    const self =
      node.type === 'ArrowFunctionExpression'
        ? frame.self
        : parent === null
          ? null
          : this.values.instanceOf(parent, isStatic === true)
    const inner: Frame = { scope, owner, region: null, self }
    for (const parameter of node.params) {
      this.pattern(parameter, inner)
    }
    if (node.body.type === 'BlockStatement') {
      scope.bindLocals(hoistedNames(node.body))
      this.declarations.declare(node.body.body, inner, { parent: null, lasting: false })
      this.each(node.body.body, inner)
    } else {
      this.visit(node.body, inner)
      this.exit('return', node.body, node.body, inner)
    }
  }

  private class(node: t.Class, outer: Frame): void {
    if (node.type === 'ClassExpression') {
      this.declarations.classExpression(node, outer)
    }
    const symbol = this.reader.symbols.get(node)
    if (symbol === undefined) {
      return
    }
    this.each([...(node.decorators ?? []), node.superClass], outer)
    const scope = new LexicalScope(outer.scope, outer.scope.run)
    if (node.id) {
      scope.bind(node.id.name, this.reader.symbol(symbol))
    }
    const frame = { ...outer, scope }
    for (const member of node.body.body) {
      if ('decorators' in member) {
        this.each(member.decorators ?? [], frame)
      }
      if (member.type === 'StaticBlock') {
        const self = this.values.instanceOf(symbol, true)
        this.block(member.body, { scope, owner: symbol, region: null, self })
        continue
      }
      if ('computed' in member && member.computed) {
        this.visit(member.key, frame)
      }
      if (member.type === 'ClassMethod' || member.type === 'ClassPrivateMethod') {
        this.function(member, frame, '@method')
      } else if ('value' in member && member.value) {
        const self = this.values.instanceOf(symbol, member.static === true)
        this.visit(member.value, { scope, owner: symbol, region: null, self })
      }
    }
  }

  private namespace(node: t.TSModuleDeclaration, frame: Frame): void {
    const symbol = this.reader.symbols.get(node)
    if (symbol === undefined || !node.body) {
      return
    }
    const inner = { ...frame, scope: new LexicalScope(frame.scope, frame.scope.run) }
    this.declarations.declare(node.body.body, inner, { parent: symbol, lasting: true })
    if (!node.declare) {
      this.each(node.body.body, inner)
    }
  }

  /** The parts of a callee that run before the call: what it is read from, not the name itself. */
  private callee(expression: t.Node, frame: Frame): void {
    const node = withoutAssertions(expression)
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      this.callee(node.object, frame)
      if (node.computed) {
        this.visit(node.property, frame)
      }
      return
    }
    if (node.type !== 'Super') {
      this.visit(node, frame)
    }
  }

  private call(node: AnyCall, frame: Frame): void {
    if (this.reader.loadedModule(node, frame)) {
      this.each(node.arguments, frame)
      return
    }
    this.callee(node.callee, frame)
    const label = calleeLabel(this.reader.read(node.callee, frame), node.callee)
    const functions = node.arguments.flatMap((argument) => inlineFunctions(argument))
    const callbacks = functions.map(({ node: inline, path }) =>
      this.declarations.callback(inline, frame, `${label}${path}`)
    )
    this.each(node.arguments, frame)
    const kind = node.type === 'NewExpression' ? 'new' : 'call'
    const passes = passedNames(node.arguments, (value) => this.reader.read(value, frame))
    this.recordCall({ kind, node, callee: node.callee, functions: callbacks, passes }, frame)
    recordTest(node, frame, this.recorder, this.reader)
    this.handoffs.record(node, frame)
  }

  private recordCall(
    call: Pick<CallFact, 'kind' | 'passes'> & {
      node: t.Node
      callee: t.Node
      functions: number[]
    },
    frame: Frame
  ): void {
    const { node, callee, kind, functions, passes } = call
    const read = this.reader.read(callee, frame)
    // `super(…)` runs the constructor of what the class extends.
    const target =
      callee.type === 'Super' && read.to === 'symbol' ? { ...read, members: ['constructor'] } : read
    this.recorder.facts.calls.push({
      ...this.recorder.step(frame, node),
      kind,
      target,
      optional: node.type === 'OptionalCallExpression' || undefined,
      callbacks: functions,
      passes
    })
  }

  private element(node: t.JSXElement, frame: Frame): void {
    const { name, attributes } = node.openingElement
    const component =
      name.type === 'JSXMemberExpression' ||
      (name.type === 'JSXIdentifier' && /^[^a-z]/.test(name.name))
    const label = name.type === 'JSXIdentifier' ? `@${name.name}` : '@element'
    const functions: number[] = []
    const passed: t.Node[] = []
    for (const attribute of attributes) {
      if (attribute.type === 'JSXSpreadAttribute') {
        continue
      }
      const { value } = attribute
      const expression = value?.type === 'JSXExpressionContainer' ? value.expression : null
      const prop = attribute.name.type === 'JSXIdentifier' ? attribute.name.name : '@attribute'
      if (expression) {
        passed.push(expression)
        for (const { node: inline, path } of inlineFunctions(expression)) {
          functions.push(this.declarations.callback(inline, frame, `${label}.${prop}${path}`))
        }
      }
    }
    this.each(attributes, frame)
    this.each(node.children, frame)
    const passes = passedNames(passed, (value) => this.reader.read(value, frame))
    if (component) {
      this.recordCall({ kind: 'jsx', node, callee: name, functions, passes }, frame)
    }
  }

  private assignment(node: t.AssignmentExpression, frame: Frame): void {
    this.pattern(node.left, frame)
    const exported = node.operator === '=' ? this.linkage.assignedExport(node.left, frame) : null
    if (exported !== null) {
      const value = assignedValue(node.right)
      // Compilers first set every export to `void 0`, which is not its value.
      if (value.type !== 'UnaryExpression') {
        this.linkage.commonJsExport(exported, value, frame)
      }
      this.visit(node.right, frame)
      return
    }
    if (['&&=', '||=', '??='].includes(node.operator)) {
      this.logical(node.operator, node, frame, (inner) =>
        this.effects.write(node.left, node, inner)
      )
      return
    }
    this.visit(node.right, frame)
    this.effects.write(node.left, node, frame)
  }

  /** Defaults and computed keys inside a pattern, which run although the names don't. */
  private pattern(pattern: t.Node, frame: Frame): void {
    switch (pattern.type) {
      case 'Identifier':
        return
      case 'AssignmentPattern':
        this.visit(pattern.right, frame)
        this.pattern(pattern.left, frame)
        return
      case 'ObjectPattern':
        for (const property of pattern.properties) {
          if (property.type === 'RestElement') {
            this.pattern(property.argument, frame)
            continue
          }
          if (property.computed) {
            this.visit(property.key, frame)
          }
          this.pattern(property.value, frame)
        }
        return
      case 'ArrayPattern':
        for (const element of pattern.elements) {
          if (element) {
            this.pattern(element, frame)
          }
        }
        return
      case 'RestElement':
        this.pattern(pattern.argument, frame)
        return
      case 'TSParameterProperty':
        this.each(pattern.decorators ?? [], frame)
        this.pattern(pattern.parameter, frame)
        return
      default:
        this.callee(pattern, frame)
    }
  }

  private exit(
    kind: 'return' | 'throw',
    node: t.Node,
    value: t.Node | null | undefined,
    frame: Frame
  ): void {
    this.recorder.facts.exits.push({
      ...this.recorder.step(frame, node),
      kind,
      digest: value ? this.recorder.source.digest(value) : null
    })
  }
}
