import { z } from 'zod'
import { digestSchema } from '../content-digest'

/** Raise this when the same source would give other facts or links. Old shards are then rebuilt. */
export const EXTRACTOR_VERSION = 1

/** Names of properties that follow a reference, such as `list` in `api.list`. */
const MAX_MEMBER_DEPTH = 8

const index = z.int().nonnegative()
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
  alias: reference.optional(),
  /** What a class extends. */
  base: reference.optional()
})

const declaration = moduleSymbol.extend({ range, digest: digestSchema, async: flag })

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
  /** An optional chain, which skips the call when a value is missing. */
  optional: flag,
  /** Functions written inline as arguments, which the target may run later or never. */
  callbacks: z.array(index),
  /** Declared or imported values handed over by name, such as the handler in `on('x', save)`. */
  passes: z.array(reference)
})
const exitFact = step.extend({ kind: z.enum(['return', 'throw']), digest: digestSchema.nullable() })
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
  digest: digestSchema
})

const regionFact = z.strictObject({
  kind: z.enum(['true', 'false', 'nullish', 'case', 'default', 'loop', 'try', 'catch', 'finally']),
  owner: index.nullable(),
  region: index.nullable(),
  guard: index.nullable(),
  range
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

/** Everything a syntax pass learns from one file. It names no path and holds no source text. */
export const moduleFactsSchema = z.strictObject({
  /** `partial` facts come from a file with syntax errors, `failed` ones hold nothing. */
  state: z.enum(['indexed', 'partial', 'failed']),
  symbols: z.array(declaration),
  imports: z.array(importFact),
  exports: z.array(exportFact),
  commonJs: z.boolean(),
  calls: z.array(callFact),
  guards: z.array(guardFact),
  regions: z.array(regionFact),
  exits: z.array(exitFact),
  effects: z.array(effectFact),
  tests: z.array(testFact)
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
export type ExportFact = z.infer<typeof exportFact>
export type ImportFact = z.infer<typeof importFact>
export type RegionFact = z.infer<typeof regionFact>
export type GuardFact = z.infer<typeof guardFact>
export type ModuleFacts = z.infer<typeof moduleFactsSchema>
export type ModuleContract = z.infer<typeof moduleContractSchema>

export type CallFact = z.infer<typeof callFact>
export type EffectFact = z.infer<typeof effectFact>

export function withMembers(target: Reference, added: readonly string[]): Reference {
  if (added.length === 0) {
    return target
  }
  // Cutting the path short would name an object as if it were the function called on it.
  return target.members.length + added.length > MAX_MEMBER_DEPTH
    ? { to: 'dynamic', reason: 'long_path', members: [] }
    : { ...target, members: [...target.members, ...added] }
}
