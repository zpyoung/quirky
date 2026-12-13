// The optional contracts a qualified Mercury owner reports. Quirky's required capabilities and
// methods are checked by the connection itself; these only say what else may be asked.

/** What an owner offers beyond what Quirky requires, and what its build refuses outright. */
export type MercuryOwnerOffers = {
  capabilities: ReadonlySet<string>
  methods: ReadonlySet<string>
  /** `runtime.describe.build.unsupported_capabilities` of a managed build. */
  refused: ReadonlySet<string>
}

export const NO_MERCURY_OWNER_OFFERS: MercuryOwnerOffers = {
  capabilities: new Set(),
  methods: new Set(),
  refused: new Set()
}

/** Reads the offers from an owner's `runtime.describe` and `rpc.discover` answers; anything that
 *  isn't a list of strings offers nothing. */
export function readMercuryOwnerOffers(
  described: Record<string, unknown>,
  discovered: Record<string, unknown>
): MercuryOwnerOffers {
  const build = described.build
  return {
    capabilities: stringSet(described.capabilities),
    methods: stringSet(discovered.methods),
    refused: stringSet(
      typeof build === 'object' && build !== null && 'unsupported_capabilities' in build
        ? build.unsupported_capabilities
        : null
    )
  }
}

function stringSet(value: unknown): ReadonlySet<string> {
  return new Set(
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  )
}
