import type * as t from '@babel/types'
import type { ConditionReader } from './condition-reader'
import type { DeclarationCollector } from './declaration-collector'
import type { FactRecorder, Frame } from './fact-recorder'
import { LexicalScope } from './lexical-scope'
import { patternNames } from './syntax-node'
import type { WriteEffects } from './write-effects'

/** Whether a loop steps the variable its condition compares, as in `for (…; at < end; at += 1)`. */
function isCounted(node: t.ForStatement | t.WhileStatement | t.DoWhileStatement): boolean {
  const { test } = node
  const update = node.type === 'ForStatement' ? node.update : null
  const stepped =
    update?.type === 'UpdateExpression'
      ? update.argument
      : update?.type === 'AssignmentExpression' && update.operator !== '='
        ? update.left
        : null
  return (
    stepped?.type === 'Identifier' &&
    test?.type === 'BinaryExpression' &&
    test.left.type === 'Identifier' &&
    test.left.name === stepped.name
  )
}

/** Reads code that only runs for some values, or more than once, and says under which condition. */
export class BranchWalker {
  constructor(
    private readonly recorder: FactRecorder,
    private readonly declarations: DeclarationCollector,
    private readonly effects: WriteEffects,
    private readonly conditions: ConditionReader,
    private readonly visit: (node: t.Node, frame: Frame) => void
  ) {}

  either(node: t.IfStatement | t.ConditionalExpression, frame: Frame): void {
    const { test, consequent, alternate } = node
    const kind = node.type === 'IfStatement' ? 'if' : 'ternary'
    if (kind === 'if') {
      this.recorder.statement(frame, test)
    }
    this.recorder.keepIfUsed(() => {
      this.visit(test, frame)
      const guard = this.recorder.guard(kind, frame, test, this.conditions.read(test, frame))
      this.branch('true', frame, consequent, guard)
      this.branch('false', frame, alternate, guard)
    })
  }

  attempt({ block, handler, finalizer }: t.TryStatement, frame: Frame): void {
    this.visit(block, this.recorder.region('try', frame, block))
    if (handler) {
      const inner = this.recorder.region('catch', frame, handler)
      const scope = new LexicalScope(frame.scope, frame.scope.run)
      scope.bindLocals(handler.param ? patternNames(handler.param) : [])
      this.visit(handler.body, { ...inner, scope })
    }
    if (finalizer) {
      this.visit(finalizer, this.recorder.region('finally', frame, finalizer))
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
  logical(
    operator: string,
    { left, right }: { left: t.Node; right: t.Node },
    frame: Frame,
    then?: (inner: Frame) => void
  ): void {
    const guard = this.recorder.guard('logical', frame, left, this.conditions.read(left, frame))
    const kind = operator.startsWith('&&')
      ? 'true'
      : operator.startsWith('||')
        ? 'false'
        : 'nullish'
    const inner = this.recorder.region(kind, frame, right, guard)
    this.visit(right, inner)
    then?.(inner)
  }

  switch(node: t.SwitchStatement, outer: Frame): void {
    const { discriminant } = node
    this.recorder.statement(outer, discriminant)
    this.visit(discriminant, outer)
    const about = this.conditions.read(discriminant, outer)
    const guard = this.recorder.guard('switch', outer, discriminant, about)
    const frame = { ...outer, scope: new LexicalScope(outer.scope, outer.scope.run) }
    this.declarations.declare(
      node.cases.flatMap(({ consequent }) => consequent),
      frame,
      { parent: null, lasting: false }
    )
    for (const one of node.cases) {
      const { test } = one
      if (test) {
        this.recorder.statement(frame, test)
        this.visit(test, frame)
      }
      const asked = test ? this.conditions.match(discriminant, test, frame) : null
      const inner =
        test && asked
          ? this.recorder.region(
              'case',
              frame,
              one,
              this.recorder.guard('case', frame, test, asked)
            )
          : this.recorder.region('default', frame, one, guard)
      one.consequent.forEach((statement) => this.visit(statement, inner))
    }
  }

  loop(node: t.ForStatement | t.WhileStatement | t.DoWhileStatement, outer: Frame): void {
    const frame = { ...outer, scope: new LexicalScope(outer.scope, outer.scope.run) }
    if (node.type === 'ForStatement' && node.init) {
      this.loopVariables(node.init, frame)
      this.visit(node.init, frame)
    }
    if (node.test && node.type !== 'DoWhileStatement') {
      this.visit(node.test, frame)
    }
    if (node.test) {
      this.recorder.statement(frame, node.test)
    }
    const guard = node.test
      ? this.recorder.guard('loop', frame, node.test, this.conditions.read(node.test, frame), {
          counted: isCounted(node) || undefined
        })
      : null
    const inner = this.recorder.region('loop', frame, node.body, guard)
    this.visit(node.body, inner)
    if (node.type === 'ForStatement') {
      if (node.update) {
        this.recorder.statement(inner, node.update)
        this.visit(node.update, inner)
      }
    } else if (node.type === 'DoWhileStatement') {
      this.visit(node.test, inner)
    }
  }

  iteration(node: t.ForInStatement | t.ForOfStatement, outer: Frame): void {
    this.visit(node.right, outer)
    this.recorder.statement(outer, node.right)
    const over = this.conditions.read(node.right, outer)
    const guard = this.recorder.guard('loop', outer, node.right, over, { each: true })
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
}
