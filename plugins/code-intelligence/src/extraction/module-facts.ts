import { z } from 'zod'
import { digestSchema } from '../content-digest'

/** Raise this when the same source would give other facts or links. Old shards are then rebuilt. */
export const EXTRACTOR_VERSION = 7

/** Names of properties that follow a reference, such as `list` in `api.list`. */
const MAX_MEMBER_DEPTH = 8

const index = z.int().nonnegative()
const codeDigest = z.string().regex(/^[a-f0-9]{16}$/)
const members = z.array(z.string()).max(MAX_MEMBER_DEPTH)
const flag = z.literal(true).optional()

/** First line, first column, last line, last column. Lines start at 1, columns at 0. */
const range = z.tuple([index, index, index, index])

/** Why only running the code can tell what an expression is. */
export const referenceReason = z.enum([
  'local_value',
  'computed_member',
  'expression',
  'this_value',
  'long_path'
])

/** What an expression names, before other modules are looked at. */
const reference = z.discriminatedUnion('to', [
  z.strictObject({
    to: z.literal('symbol'),
    symbol: index,
    members,
    /** Set for `this.x` in an instance method, where a subclass can replace `x`. */
    instance: flag,
    /** Set for `super.x`: look in what the class extends, not in the class. */
    inherited: flag
  }),
  /** Members start with the imported name, such as `default`. None means the whole module. */
  z.strictObject({ to: z.literal('import'), import: index, members }),
  z.strictObject({ to: z.literal('global'), members }),
  z.strictObject({
    to: z.literal('dynamic'),
    reason: referenceReason,
    members
  })
])

export const symbolKind = z.enum([
  'function',
  'callback',
  'class',
  'constructor',
  'method',
  'getter',
  'setter',
  'property',
  'object',
  'variable',
  'enum',
  'enum_member',
  'interface',
  'type',
  'namespace'
])

const moduleSymbol = z.strictObject({
  /** Unique in its module: `Store.save`, or `load>retry` for a function inside `load`. */
  name: z.string(),
  kind: symbolKind,
  /** The class, object, enum or namespace this is a member of, and its own name there. */
  parent: index.nullable(),
  member: z.string().optional(),
  /** Digest of everything a caller can see in the declaration. */
  signature: digestSchema.nullable(),
  static: flag,
  /** A private member, which no subclass can replace. */
  sealed: flag,
  /** Assigned again after its declaration. */
  reassigned: flag,
  /** Digests of the contract names a constant holds: its own under `''`, or one for each member. */
  holds: z.record(z.string(), digestSchema).optional(),
  alias: reference.optional(),
  /** What a class extends. */
  base: reference.optional()
})

const declaration = moduleSymbol.extend({
  range,
  digest: digestSchema,
  /** Digest of what a function does, without its name, comments, layout and types. */
  code: codeDigest.optional(),
  async: flag,
  /** The numbers a constant holds: its own under `''`, or one for each member. */
  numbers: z.record(z.string(), z.number()).optional()
})

const importFact = z.strictObject({
  /** Null when the specifier is computed. */
  specifier: z.string().nullable(),
  kind: z.enum(['static', 'type', 'reexport', 'dynamic', 'require']),
  owner: index.nullable(),
  range,
  names: z.array(z.strictObject({ imported: z.string(), local: z.string(), type: flag }))
})

const exportFact = z.discriminatedUnion('kind', [
  /** `export =` and `module.exports =` use the name `=`. */
  z.strictObject({ kind: z.literal('symbols'), name: z.string(), symbols: z.array(index) }),
  z.strictObject({ kind: z.literal('reference'), name: z.string(), target: reference }),
  z.strictObject({ kind: z.literal('star'), import: index })
])

/** One side of a comparison. A string is only known by its digest. */
const operand = z.discriminatedUnion('is', [
  /** `label` is how it is written, such as `plugin.status`. */
  z.strictObject({ is: z.enum(['name', 'call']), label: z.string(), ref: reference.optional() }),
  z.strictObject({ is: z.literal('number'), value: z.number() }),
  z.strictObject({ is: z.literal('text'), digest: codeDigest }),
  z.strictObject({ is: z.literal('constant'), value: z.enum(['true', 'false', 'null']) }),
  z.strictObject({ is: z.literal('other') })
])

/** One question a condition asks. Without `right`, whether `left` holds a value that counts as true. */
const term = z.strictObject({
  op: z.enum(['===', '==', '<', '>', 'in', 'instanceof', 'truthy']),
  /** Set for `!==`, `>=`, `!x` and so on, which ask the opposite. */
  negated: flag,
  left: operand,
  right: operand.optional(),
  range
})

const condition = z.strictObject({
  /** Digest of the condition without its outer negation, so an inverted one has the same. */
  digest: codeDigest,
  negated: flag,
  /** Whether every term has to hold, any of them, or some mix. */
  join: z.enum(['one', 'all', 'any', 'mixed']),
  terms: z.array(term),
  /** Terms there was no room for. */
  omitted: index.optional()
})

/** Where a step sits. `sequence` follows evaluation order across calls, exits and effects. */
const step = z.strictObject({
  owner: index.nullable(),
  region: index.nullable(),
  sequence: index,
  range
})

const callFact = step.extend({
  kind: z.enum(['call', 'new', 'jsx', 'tag']),
  target: reference,
  /** How a value nobody can place is written, such as `onDone` for a parameter. */
  label: z.string().optional(),
  /** The arguments that are always the same number. */
  numbers: z.array(z.number()).optional(),
  /** An optional chain, which skips the call when a value is missing. */
  optional: flag,
  /** Functions written inline as arguments, which the target may run later or never. */
  callbacks: z.array(index),
  /** Declared or imported values handed over by name, such as the handler in `on('x', save)`. */
  passes: z.array(reference),
  /** Nothing uses what the call gives: a statement of its own, or `void`. */
  dropped: flag,
  /** What `catch` or the second argument of `then` runs when the promise before it is rejected. */
  onRejected: reference.optional(),
  /** The name of an argument that looks like a key by which the target can tell a repeat. */
  repeatKey: z.string().optional()
})
const exitFact = step.extend({
  kind: z.enum(['return', 'throw']),
  digest: digestSchema.nullable(),
  /** The same without comments, layout and types. */
  code: codeDigest.nullable(),
  value: operand.optional(),
  /** What the value asks, when it is a comparison. */
  condition: condition.optional()
})
/** What ends one turn of a loop, or the whole loop. `break` also ends a `case`. */
const jumpFact = step.extend({
  kind: z.enum(['break', 'continue']),
  /** Names the statement it leaves, which can be further out than the nearest loop. */
  labelled: flag
})
const effectFact = step.extend({
  kind: z.enum(['write', 'delete', 'await', 'yield']),
  target: reference.nullable()
})

const guardFact = z.strictObject({
  kind: z.enum(['if', 'ternary', 'logical', 'switch', 'case', 'loop']),
  owner: index.nullable(),
  region: index.nullable(),
  /** The predicate only. */
  range,
  digest: digestSchema,
  condition,
  /** A loop over the members of something, which ends with them. */
  each: flag,
  /** A `for` loop that steps the variable its condition compares. */
  counted: flag
})

const regionFact = z.strictObject({
  kind: z.enum(['true', 'false', 'nullish', 'case', 'default', 'loop', 'try', 'catch', 'finally']),
  owner: index.nullable(),
  region: index.nullable(),
  guard: index.nullable(),
  range
})

/** Every simple statement and predicate, so that an edit no other fact shows is still noticed. */
const statementFact = z.strictObject({
  owner: index.nullable(),
  range,
  code: z.string().regex(/^[a-f0-9]{8}$/)
})

const testFact = z.strictObject({
  kind: z.enum(['suite', 'case']),
  owner: index.nullable(),
  body: index,
  titleDigest: digestSchema.nullable(),
  /** False when only the function's name suggests a test. */
  certain: z.boolean(),
  range
})

/** Where code hands work to code it doesn't call: another process, a listener or a plugin. */
export const handoffTransport = z.enum([
  /** Renderer to main. */
  'electron-ipc',
  /** Main to renderer. */
  'electron-push',
  'preload-bridge',
  'runtime-rpc',
  'event',
  'plugin-command',
  'plugin-request',
  'plugin-export',
  'plugin-job'
])

const contractName = z.discriminatedUnion('to', [
  /** The only strings the index keeps, and only when they have the shape of a contract name. */
  z.strictObject({ to: z.literal('name'), name: z.string(), constant: reference.optional() }),
  /** A template: the fixed text around each computed part. */
  z.strictObject({ to: z.literal('pattern'), parts: z.array(z.string()) }),
  /** A constant, told apart by its declaration and by a digest of what it holds. */
  z.strictObject({ to: z.literal('constant'), constant: reference }),
  z.strictObject({ to: z.literal('dynamic'), reason: z.enum(['computed', 'parameter']) })
])

const handoffFact = z.strictObject({
  /** The call that sends or registers. */
  call: index,
  transport: handoffTransport,
  role: z.enum(['send', 'handle']),
  /** False when only the shape of the call suggests this transport. */
  certain: z.boolean(),
  name: contractName,
  /** What an event is emitted or listened for on. */
  scope: reference.optional(),
  /** The plugin a request names, and the version it asks for. */
  provider: contractName.optional(),
  version: index.nullable().optional(),
  handler: reference.optional(),
  /** Set when a local function sends for its caller, which named the contract in this call. */
  forwarded: flag
})

export const declarationKind = z.enum([
  'command',
  'tool',
  'panel',
  'workflow',
  'job',
  'provides',
  'export',
  'request',
  'call',
  'live_resource'
])

/** One contribution in a `quirky-plugin.json`. Declaring something registers nothing yet. */
const pluginDeclaration = z.strictObject({
  kind: declarationKind,
  name: z.string(),
  version: index.nullable(),
  /** The command that answers. */
  handler: z.string().nullable(),
  /** The plugin a request or a call goes to. */
  provider: z.string().nullable(),
  consumers: z.array(z.string()),
  range
})

/** Everything a syntax pass learns from one file. It names no path and holds no source text. */
export const moduleFactsSchema = z.strictObject({
  /** `partial` facts come from a file with syntax errors, `failed` ones hold nothing. */
  state: z.enum(['indexed', 'partial', 'failed']),
  /** Digest of everything the file runs. Null when nothing read it as code. */
  code: codeDigest.nullable(),
  symbols: z.array(declaration),
  imports: z.array(importFact),
  exports: z.array(exportFact),
  commonJs: z.boolean(),
  calls: z.array(callFact),
  guards: z.array(guardFact),
  regions: z.array(regionFact),
  exits: z.array(exitFact),
  jumps: z.array(jumpFact),
  effects: z.array(effectFact),
  statements: z.array(statementFact),
  tests: z.array(testFact),
  handoffs: z.array(handoffFact),
  /** Only for a plugin manifest, which has no code. */
  plugin: z.strictObject({ key: z.string(), declarations: z.array(pluginDeclaration) }).optional()
})

/** The part of a module other modules can depend on. It has no positions, so moving code keeps it. */
export const moduleContractSchema = z.strictObject({
  state: moduleFactsSchema.shape.state,
  symbols: z.array(moduleSymbol),
  imports: z.array(z.strictObject({ specifier: z.string().nullable() })),
  exports: z.array(exportFact),
  commonJs: z.boolean()
})

export type FactState = ModuleFacts['state']
export type SourceRange = z.infer<typeof range>
export type Reference = z.infer<typeof reference>
export type SymbolKind = z.infer<typeof symbolKind>
export type ModuleSymbol = z.infer<typeof moduleSymbol>
export type Declaration = z.infer<typeof declaration>
export type ImportFact = z.infer<typeof importFact>
export type Operand = z.infer<typeof operand>
export type Term = z.infer<typeof term>
export type Condition = z.infer<typeof condition>
export type ExitFact = z.infer<typeof exitFact>
export type StatementFact = z.infer<typeof statementFact>
export type RegionFact = z.infer<typeof regionFact>
export type GuardFact = z.infer<typeof guardFact>
export type ModuleFacts = z.infer<typeof moduleFactsSchema>
export type ModuleContract = z.infer<typeof moduleContractSchema>

export type CallFact = z.infer<typeof callFact>
export type JumpFact = z.infer<typeof jumpFact>
export type EffectFact = z.infer<typeof effectFact>
export type ContractName = z.infer<typeof contractName>
export type HandoffFact = z.infer<typeof handoffFact>
export type HandoffTransport = z.infer<typeof handoffTransport>
export type PluginDeclaration = z.infer<typeof pluginDeclaration>

export function withMembers(target: Reference, added: readonly string[]): Reference {
  if (added.length === 0) {
    return target
  }
  // Cutting the path short would name an object as if it were the function called on it.
  return target.members.length + added.length > MAX_MEMBER_DEPTH
    ? { to: 'dynamic', reason: 'long_path', members: [] }
    : { ...target, members: [...target.members, ...added] }
}
