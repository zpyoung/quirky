// The host-issued execution policy Quirky binds to each Mercury session before any turn may run.
// The owner refuses work on an unbound session in required mode, and drops a binding when the
// private connection that made it closes, so a binding is only as live as that connection.

import { createHash } from 'node:crypto'
import { MERCURY_EXECUTION_POLICY_CONTRACT } from '../../shared/mercury-runtime'
import { isRecord } from './mercury-owner-control'

export const MERCURY_POLICY_VERSION = 1

export type MercuryToolSource =
  | 'builtin'
  | 'delegation'
  | 'memory'
  | 'clarification'
  | 'channel'
  | 'warlock'
  | 'mcp:profile'
  | `mcp:plugin:${string}`

export type MercuryToolGrant = {
  name: string
  source: MercuryToolSource
  /** `sha256:<hex>` of the definition offered to the model; required for every `mcp:*` grant. */
  schemaDigest?: string
  required?: boolean
}

/** What a caller decides about a session's tools; profile, session and generation come from the
 *  owner the binding is made against, never from the caller. */
export type MercuryPolicyGrant = {
  policyId: string
  revision: number
  actor: string
  role: string
  tools: readonly MercuryToolGrant[]
}

/** The tool-free grant a session gets until a caller names its tools: an intentional empty
 *  inventory, so a turn can run and nothing executes. */
export function emptyMercuryPolicyGrant(role: string): MercuryPolicyGrant {
  return { policyId: `quirky-${role}`, revision: 1, actor: 'quirky-host', role, tools: [] }
}

export type MercuryPolicyDocument = {
  version: 1
  policy_id: string
  revision: number
  actor: string
  role: string
  profile: string
  session: string
  gateway_generation: number
  tools: { name: string; source: string; schema_digest?: string; required: boolean }[]
}

const SCHEMA_DIGEST = /^sha256:[0-9a-f]{64}$/
const GRANT_SOURCE =
  /^(builtin|delegation|memory|clarification|channel|warlock|mcp:profile|mcp:plugin:[A-Za-z0-9_-]{1,64})$/

/** The normalized document for `grant` on one owner's session: `required` always present, an
 *  absent schema digest omitted, and every MCP grant pinned, as required mode demands. */
export function mercuryPolicyDocument(
  grant: MercuryPolicyGrant,
  binding: { profileId: string; sessionId: string; authorityEpoch: number }
): MercuryPolicyDocument {
  if (!Number.isSafeInteger(grant.revision) || grant.revision < 1) {
    throw new Error('A Mercury policy revision is a positive integer.')
  }
  const names = new Set<string>()
  const tools = grant.tools.map((tool) => {
    if (!GRANT_SOURCE.test(tool.source) || tool.name.length === 0) {
      throw new Error(`Mercury cannot grant ${tool.name} from ${tool.source}.`)
    }
    if (tool.source.startsWith('mcp:') && !tool.schemaDigest) {
      throw new Error(`Mercury needs a schema digest to grant the MCP tool ${tool.name}.`)
    }
    if (tool.schemaDigest !== undefined && !SCHEMA_DIGEST.test(tool.schemaDigest)) {
      throw new Error(`The schema digest for ${tool.name} is not a sha256 digest.`)
    }
    const key = `${tool.source}\u0000${tool.name}`
    if (names.has(key)) {
      throw new Error(`Mercury policy grants ${tool.name} twice.`)
    }
    names.add(key)
    return {
      name: tool.name,
      source: tool.source,
      ...(tool.schemaDigest === undefined ? {} : { schema_digest: tool.schemaDigest }),
      required: tool.required ?? true
    }
  })
  return {
    version: MERCURY_POLICY_VERSION,
    policy_id: grant.policyId,
    revision: grant.revision,
    actor: grant.actor,
    role: grant.role,
    profile: binding.profileId,
    session: binding.sessionId,
    gateway_generation: binding.authorityEpoch,
    tools
  }
}

/** The conformance canonical form: keys sorted by code point, no whitespace, strings escaped as
 *  JSON.stringify escapes them, integers only. */
export function canonicalMercuryJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Mercury canonical JSON carries integers only.')
    }
    return String(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalMercuryJson).join(',')}]`
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort(compareCodePoints)
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalMercuryJson(value[key])}`).join(',')}}`
  }
  throw new Error('Mercury canonical JSON has no form for this value.')
}

export function mercuryDigest(value: unknown): string {
  return `sha256:${createHash('sha256').update(canonicalMercuryJson(value), 'utf8').digest('hex')}`
}

/** The digest a tool definition is pinned by, over the form the model is offered. */
export function mercuryToolSchemaDigest(definition: {
  name: string
  description: string
  parameters: unknown
}): string {
  return mercuryDigest({ type: 'function', function: definition })
}

/** An MCP tool as the owner offers it: `<prefix>__<name>`, `External MCP tool` when undescribed. */
export function mercuryMcpToolDefinition(
  prefix: string,
  tool: { name: string; description?: string; inputSchema: unknown }
): { name: string; description: string; parameters: unknown } {
  return {
    name: `${prefix}__${tool.name}`,
    description: tool.description ?? 'External MCP tool',
    parameters: tool.inputSchema
  }
}

export type MercuryPolicyState = 'active' | 'unavailable' | 'invalidated' | 'revoked' | 'unbound'

export type MercuryPolicyReport = {
  state: MercuryPolicyState
  reason: string | null
  policyDigest: string | null
  revision: number | null
  gatewayGeneration: number | null
  missing: string[]
}

/** Reads a `session.policy` report; anything malformed reads as unavailable, never active. */
export function readMercuryPolicyReport(value: unknown): MercuryPolicyReport {
  const fallback: MercuryPolicyReport = {
    state: 'unavailable',
    reason: 'malformed_report',
    policyDigest: null,
    revision: null,
    gatewayGeneration: null,
    missing: []
  }
  if (!isRecord(value)) {
    return fallback
  }
  const state = value.state
  if (
    state !== 'active' &&
    state !== 'unavailable' &&
    state !== 'invalidated' &&
    state !== 'revoked' &&
    state !== 'unbound'
  ) {
    return fallback
  }
  if (state !== 'unbound' && value.extension !== MERCURY_EXECUTION_POLICY_CONTRACT) {
    return fallback
  }
  const missing = Array.isArray(value.missing)
    ? value.missing
        .map((entry) => (isRecord(entry) && typeof entry.name === 'string' ? entry.name : null))
        .filter((name): name is string => name !== null)
    : []
  return {
    state,
    reason: typeof value.reason === 'string' ? value.reason : null,
    policyDigest: typeof value.policy_digest === 'string' ? value.policy_digest : null,
    revision: Number.isSafeInteger(value.revision) ? Number(value.revision) : null,
    gatewayGeneration: Number.isSafeInteger(value.gateway_generation)
      ? Number(value.gateway_generation)
      : null,
    missing
  }
}

/** Whether a bind reply proves the owner holds exactly `document`, active, for this session. */
export function mercuryPolicyBound(report: unknown, document: MercuryPolicyDocument): boolean {
  if (!isRecord(report)) {
    return false
  }
  const read = readMercuryPolicyReport(report)
  return (
    read.state === 'active' &&
    read.policyDigest === mercuryDigest(document) &&
    read.revision === document.revision &&
    read.gatewayGeneration === document.gateway_generation &&
    report.session === document.session &&
    report.profile === document.profile
  )
}

/**
 * Whether the bound report offers exactly the document's tools: each granted tool present from its
 * source with its pinned digest, nothing else offered, and no MCP server listing a tool the grant
 * never named. An unexpected server tool means the endpoint isn't the one Quirky granted.
 */
export function mercuryInventoryMatches(report: unknown, document: MercuryPolicyDocument): boolean {
  if (!isRecord(report) || !Array.isArray(report.tools)) {
    return false
  }
  const granted = new Map(document.tools.map((tool) => [tool.name, tool]))
  const offered = new Set<string>()
  for (const entry of report.tools) {
    const grant = isRecord(entry) && typeof entry.name === 'string' ? granted.get(entry.name) : null
    if (!grant || !isRecord(entry) || entry.source !== grant.source) {
      return false
    }
    if (grant.schema_digest !== undefined && entry.schema_digest !== grant.schema_digest) {
      return false
    }
    offered.add(grant.name)
  }
  if (document.tools.some((tool) => tool.required && !offered.has(tool.name))) {
    return false
  }
  const withheld = Array.isArray(report.withheld) ? report.withheld : []
  return !withheld.some(
    (entry) =>
      isRecord(entry) && typeof entry.source === 'string' && entry.source.startsWith('mcp:')
  )
}

function compareCodePoints(a: string, b: string): number {
  const left = [...a]
  const right = [...b]
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0)
    if (difference !== 0) {
      return difference
    }
  }
  return left.length - right.length
}
