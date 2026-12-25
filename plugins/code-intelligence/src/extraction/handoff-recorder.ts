import type * as t from '@babel/types'
import { calleePath, heldNames, namePattern, propertyOf, writtenName } from './contract-name'
import type { ExpressionReader } from './expression-reference'
import type { FactRecorder, Frame } from './fact-recorder'
import type { LexicalScope } from './lexical-scope'
import type { ContractName, HandoffFact } from './module-facts'
import { withoutAssertions, type FunctionNode } from './syntax-node'

type AnyCall = t.CallExpression | t.OptionalCallExpression | t.NewExpression
type Site = Pick<HandoffFact, 'transport' | 'role' | 'certain'> & {
  name: t.Node | null
  handler?: t.Node | null
  scope?: t.Node | 'window'
  provider?: t.Node | null
  version?: t.Node | null
}
type Parameter = { owner: number; at: number }

const MAIN_HANDLERS: ReadonlySet<string> = new Set(['handle', 'handleOnce', 'on', 'once'])
const RENDERER_SENDS: ReadonlySet<string> = new Set(['invoke', 'send', 'sendSync'])
const LISTENERS: ReadonlySet<string> = new Set([
  'on',
  'once',
  'addListener',
  'prependListener',
  'addEventListener'
])
const RPC_DEFINITIONS: ReadonlySet<string> = new Set(['defineMethod', 'defineStreamingMethod'])
/** Functions that call a runtime method, and which argument names it. */
const RPC_FUNCTIONS: ReadonlyMap<string, number> = new Map([
  ['callRuntimeRpc', 1],
  ['callRuntimeGit', 1],
  ['callStructuredAgentSession', 1],
  ['callRuntimeResult', 0],
  ['callRuntimeResultWithOwner', 0]
])
const RPC_CLIENT_METHODS: ReadonlySet<string> = new Set([
  'call',
  'request',
  'sendRequest',
  'subscribe'
])
const RPC_NAME = /^[a-z]\w*(?:\.\w+)+$/
const CHANNEL_NAME = /^[\w-]+:/
const CUSTOM_EVENTS: ReadonlySet<string> = new Set(['CustomEvent', 'Event'])

function objectArgument(node: t.Node | undefined): t.ObjectExpression | null {
  const value = node && withoutAssertions(node)
  return value?.type === 'ObjectExpression' ? value : null
}

function receiver(callee: t.Node): t.Node | 'window' {
  const node = withoutAssertions(callee)
  return node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression'
    ? node.object
    : 'window'
}

/** Recognises the calls that cross a process, listener or plugin boundary, by how they are written. */
export class HandoffRecorder {
  private readonly constants = new Map<number, string>()
  private readonly bindings = new Map<object, Parameter>()
  /** The names a call spells out, kept only until `finish` has matched local senders to them. */
  private readonly written = new Map<number, (string | null)[]>()
  private readonly nameParameters = new Map<number, Parameter>()

  constructor(
    private readonly recorder: FactRecorder,
    private readonly reader: ExpressionReader
  ) {}

  constant({ id, init }: t.VariableDeclarator, frame: Frame): void {
    const held = init && id.type === 'Identifier' ? heldNames(init) : []
    const target = held.length > 0 ? this.reader.read(id, frame) : null
    if (target?.to !== 'symbol') {
      return
    }
    this.recorder.facts.symbols[target.symbol]!.holds = Object.fromEntries(held)
    const name = writtenName(init)
    if (name !== null) {
      this.constants.set(target.symbol, name)
    }
  }

  parameters(owner: number, { params }: FunctionNode, scope: LexicalScope): void {
    for (const [at, param] of params.entries()) {
      const found = param.type === 'Identifier' ? scope.find(param.name) : null
      if (found) {
        this.bindings.set(found.binding, { owner, at })
      }
    }
  }

  /** Reads the call that was recorded last. */
  record(node: AnyCall, frame: Frame): void {
    const { calls, handoffs } = this.recorder.facts
    const call = calls.length - 1
    const written = node.arguments.map((argument) => writtenName(argument))
    if (calls[call]?.target.to === 'symbol' && written.some((name) => name !== null)) {
      this.written.set(call, written)
    }
    const site = this.site(node, frame)
    if (!site) {
      return
    }
    const { name, handler, scope, provider, version, ...rest } = site
    const parameter = name && this.parameter(name, frame)
    if (parameter) {
      this.nameParameters.set(handoffs.length, parameter)
    }
    const number = version && withoutAssertions(version)
    handoffs.push({
      call,
      ...rest,
      name: parameter ? { to: 'dynamic', reason: 'parameter' } : this.name(name, frame),
      ...(scope === undefined
        ? {}
        : {
            scope:
              scope === 'window'
                ? { to: 'global' as const, members: ['window'] }
                : this.reader.read(scope, frame)
          }),
      ...(provider === undefined ? {} : { provider: this.name(provider, frame) }),
      ...(version === undefined
        ? {}
        : { version: number?.type === 'NumericLiteral' ? number.value : null }),
      ...(handler ? { handler: this.reader.read(handler, frame) } : {})
    })
  }

  /** Fills in constants of this file, and what callers of a local sender ask it to send. */
  finish(): void {
    const { facts } = this.recorder
    const own = facts.handoffs.map((handoff) => ({
      ...handoff,
      name: this.known(handoff.name),
      ...(handoff.provider ? { provider: this.known(handoff.provider) } : {})
    }))
    const forwarded = [...this.nameParameters].flatMap(([at, { owner, at: argument }]) =>
      [...this.written].flatMap(([call, names]): HandoffFact[] => {
        const { target } = facts.calls[call]!
        const name = names[argument]
        const sends =
          target.to === 'symbol' && target.symbol === owner && target.members.length === 0
        return sends && name
          ? [{ ...own[at]!, call, name: { to: 'name', name }, forwarded: true }]
          : []
      })
    )
    facts.handoffs = [...own, ...forwarded].sort((a, b) => a.call - b.call)
  }

  private known(name: ContractName): ContractName {
    if (name.to !== 'constant' || name.constant.to !== 'symbol') {
      return name
    }
    const { symbol, members } = name.constant
    const value = members.length === 0 ? this.constants.get(symbol) : undefined
    return value === undefined || this.recorder.facts.symbols[symbol]!.reassigned
      ? name
      : { to: 'name', name: value, constant: name.constant }
  }

  private parameter(expression: t.Node, { scope }: Frame): Parameter | null {
    const node = withoutAssertions(expression)
    const found = node.type === 'Identifier' ? scope.find(node.name) : null
    return (found && this.bindings.get(found.binding)) ?? null
  }

  private name(expression: t.Node | null, frame: Frame): ContractName {
    const name = writtenName(expression)
    if (name !== null) {
      return { to: 'name', name }
    }
    const parts = expression && namePattern(expression)
    if (parts) {
      return { to: 'pattern', parts }
    }
    const target = expression && this.reader.read(expression, frame)
    return target?.to === 'symbol' || target?.to === 'import'
      ? { to: 'constant', constant: target }
      : { to: 'dynamic', reason: 'computed' }
  }

  private site(node: AnyCall, frame: Frame): Site | null {
    if (node.type === 'NewExpression') {
      return null
    }
    const path = calleePath(node.callee)
    const [method = '*', owner] = path.toReversed()
    const [first = null, second = null] = node.arguments
    return (
      this.electron(method, owner, node, frame) ??
      this.runtime(method, path.length, node, frame) ??
      this.plugin(method, owner, node) ??
      this.event(method, path.length, node.callee, first, second)
    )
  }

  private electron(
    method: string,
    owner: string | undefined,
    { callee, arguments: args }: AnyCall,
    frame: Frame
  ): Site | null {
    const name = args[0] ?? null
    const handler = args[1] ?? null
    const certain = this.comesFrom(callee, frame, (specifier) => specifier === 'electron')
    if (owner === 'ipcMain' && MAIN_HANDLERS.has(method)) {
      return { transport: 'electron-ipc', role: 'handle', certain, name, handler }
    }
    if (owner === 'ipcRenderer' && RENDERER_SENDS.has(method)) {
      return { transport: 'electron-ipc', role: 'send', certain, name }
    }
    if (owner === 'ipcRenderer' && LISTENERS.has(method)) {
      return { transport: 'electron-push', role: 'handle', certain, name, handler }
    }
    if (owner === 'contextBridge' && method === 'exposeInMainWorld') {
      return { transport: 'preload-bridge', role: 'handle', certain, name, handler }
    }
    const channel = writtenName(name)
    const pushes =
      owner === 'webContents' ||
      owner === 'sender' ||
      (owner !== undefined && channel !== null && CHANNEL_NAME.test(channel))
    return method === 'send' && pushes
      ? { transport: 'electron-push', role: 'send', certain: false, name }
      : null
  }

  private runtime(method: string, depth: number, node: AnyCall, frame: Frame): Site | null {
    const [first] = node.arguments
    if (depth === 1) {
      const certain = this.comesFrom(node.callee, frame, () => true)
      if (RPC_DEFINITIONS.has(method)) {
        const definition = objectArgument(first)
        return definition
          ? {
              transport: 'runtime-rpc',
              role: 'handle',
              certain,
              name: propertyOf(definition, 'name'),
              handler: propertyOf(definition, 'handler')
            }
          : null
      }
      const at = RPC_FUNCTIONS.get(method)
      return at === undefined
        ? null
        : { transport: 'runtime-rpc', role: 'send', certain, name: node.arguments[at] ?? null }
    }
    const name = writtenName(first)
    // `call` and `request` are common names, so only the shape of a method name tells them apart.
    const named = name !== null && RPC_NAME.test(name)
    return RPC_CLIENT_METHODS.has(method) && (named || method === 'sendRequest')
      ? { transport: 'runtime-rpc', role: 'send', certain: false, name: first ?? null }
      : null
  }

  private plugin(
    method: string,
    owner: string | undefined,
    { arguments: [first, second] }: AnyCall
  ): Site | null {
    const request = objectArgument(first)
    const field = (key: string) => request && propertyOf(request, key)
    if (owner === 'requests' && method === 'send') {
      const [name, provider, version] = [field('name'), field('pluginKey'), field('version')]
      return { transport: 'plugin-request', role: 'send', certain: true, name, provider, version }
    }
    if (owner === 'plugins' && method === 'call' && request) {
      const [name, provider, version] = [field('name'), field('pluginKey'), field('version')]
      return { transport: 'plugin-export', role: 'send', certain: true, name, provider, version }
    }
    if (owner === 'jobs' && method === 'enqueue') {
      const [name, version] = [field('handler'), field('version')]
      return { transport: 'plugin-job', role: 'send', certain: true, name, version }
    }
    // Command line parsers also have `command(name, description)`, which hands over no function.
    const handler = second && withoutAssertions(second)
    return owner !== undefined &&
      (method === 'command' || method === 'workflow') &&
      first &&
      handler &&
      handler.type !== 'StringLiteral' &&
      handler.type !== 'TemplateLiteral' &&
      handler.type !== 'ObjectExpression'
      ? { transport: 'plugin-command', role: 'handle', certain: true, name: first, handler }
      : null
  }

  private event(
    method: string,
    depth: number,
    callee: t.Node,
    first: t.Node | null,
    second: t.Node | null
  ): Site | null {
    const scope = receiver(callee)
    if (method === 'emit' && depth > 1 && first) {
      return { transport: 'event', role: 'send', certain: true, name: first, scope }
    }
    if (method === 'dispatchEvent' && first) {
      const event = withoutAssertions(first)
      const made =
        event.type === 'NewExpression' && CUSTOM_EVENTS.has(calleePath(event.callee).join('.'))
      return made
        ? {
            transport: 'event',
            role: 'send',
            certain: true,
            name: event.arguments[0] ?? null,
            scope
          }
        : null
    }
    const listens = LISTENERS.has(method) && (depth > 1 || method === 'addEventListener')
    return listens && first && second
      ? { transport: 'event', role: 'handle', certain: true, name: first, handler: second, scope }
      : null
  }

  /** Whether what is called was imported, and from where. */
  private comesFrom(
    callee: t.Node,
    frame: Frame,
    accepts: (specifier: string | null) => boolean
  ): boolean {
    const target = this.reader.read(callee, frame)
    return target.to === 'import' && accepts(this.recorder.facts.imports[target.import]!.specifier)
  }
}
