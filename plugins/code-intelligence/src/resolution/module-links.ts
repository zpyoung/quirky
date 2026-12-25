import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { referenceReason, symbolKind } from '../extraction/module-facts'

const index = z.int().nonnegative()
const members = z.array(z.string())

const linkTarget = z.discriminatedUnion('to', [
  z.strictObject({
    to: z.literal('symbol'),
    path: z.string(),
    symbol: z.string(),
    kind: symbolKind,
    /** The signature this link was made against. */
    signature: digestSchema.nullable(),
    /** `overridable` members can be replaced by a subclass, `reassigned` ones by later code. */
    certainty: z.enum(['exact', 'overridable', 'reassigned'])
  }),
  z.strictObject({ to: z.literal('module'), path: z.string() }),
  /** A file this index doesn't parse, such as a stylesheet. */
  z.strictObject({ to: z.literal('file'), path: z.string() }),
  /** Code outside the snapshot, such as a package or a Node module. */
  z.strictObject({ to: z.literal('external'), specifier: z.string(), members }),
  z.strictObject({ to: z.literal('global'), members }),
  z.strictObject({
    to: z.literal('ambiguous'),
    candidates: z.array(z.strictObject({ path: z.string(), symbol: z.string() })),
    /** False when something this index can't name is a candidate too. */
    complete: z.boolean()
  }),
  /** Only running the code can tell. */
  z.strictObject({
    to: z.literal('dynamic'),
    reason: z.enum([
      ...referenceReason.options,
      'computed_specifier',
      'value_member',
      'accessor_value',
      'external_star'
    ]),
    members
  }),
  /** The code names something definite that is not in the index. */
  z.strictObject({
    to: z.literal('unresolved'),
    reason: z.enum([
      'module_not_found',
      'unindexed_module',
      'export_not_found',
      'member_not_found',
      'cycle'
    ]),
    members
  })
])

/** What a handoff names once other files are known. */
const linkedHandoff = z.strictObject({
  /** Every name it can be found under: its text, `path#symbol` for a constant, and `=` with a digest of the text. */
  names: z.array(z.string()),
  /** The same for the plugin a request goes to. */
  providers: z.array(z.string()).optional(),
  /** What an event travels over. Null when only running the code can tell. */
  scope: z.string().nullable().optional(),
  handler: index.optional(),
  /** The functions an object given to another world holds, by the path that calls them. */
  exposes: z.array(z.strictObject({ name: z.string(), target: index })).optional()
})

/** What the names in one module stand for. The lists run parallel to those in its facts. */
export const moduleLinksSchema = z.strictObject({
  /** Each target once. Everything else is a position in this list. */
  targets: z.array(linkTarget),
  imports: z.array(index),
  /** What each name in an import stands for. */
  names: z.array(z.array(index)),
  /** A star export points at the module it repeats. */
  exports: z.array(index),
  calls: z.array(z.strictObject({ target: index, passes: z.array(index) })),
  effects: z.array(index.nullable()),
  handoffs: z.array(linkedHandoff),
  symbols: z.array(
    z.strictObject({ symbol: index, alias: index.optional(), base: index.optional() })
  )
})

export type LinkTarget = z.infer<typeof linkTarget>
export type LinkedHandoff = z.infer<typeof linkedHandoff>
export type ModuleLinks = z.infer<typeof moduleLinksSchema>
