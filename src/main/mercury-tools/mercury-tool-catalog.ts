// The tools one role's Mercury profile is offered over Quirky's MCP bridge, and the exact policy
// grant that pins each one by name, source and schema digest. Reads reuse the Avatar gate's read
// verbs, which keep their own caller, rule and host checks; every write is a typed proposal.

import { z } from 'zod'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'
import type { AvatarVerb } from '../../shared/avatar/avatar-verb-definition'
import { BOT_VERBS } from '../../shared/bots/bot-verbs'
import type { AvatarGate } from '../avatar/avatar-gate'
import {
  canonicalMercuryJson,
  mercuryMcpToolDefinition,
  mercuryToolSchemaDigest,
  type MercuryPolicyGrant
} from '../mercury/mercury-execution-policy'
import {
  MercuryToolRefusal,
  type MercuryProposalOperation,
  type MercuryResourceRead,
  type MercuryToolCaller,
  type MercuryToolRole,
  type MercuryToolScope
} from './mercury-tool-contract'
import type { MercuryAssignmentTool } from './mercury-assignment-tools'
import { mercuryPlanArgs, type MercuryPlanService } from './mercury-plan-service'
import type { MercuryProposalService } from './mercury-proposal-service'

export const MERCURY_TOOL_PREFIX = 'mcp'
const TOOL_NAME = /^[A-Za-z0-9_-]+$/
const MAX_EXPOSED_NAME = 64
/** Gate verbs that describe the gate itself rather than read Quirky. */
const GATE_META_VERBS: ReadonlySet<string> = new Set(['verbs.find', 'avatar.check'])

export type MercuryBridgeTool = {
  /** The name the bridge serves; the model sees it as `mcp__<name>`. */
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** `read` needs a reading chat; `propose` and `assignment` need one that may propose. */
  kind: 'read' | 'propose' | 'assignment'
  run(caller: MercuryToolCaller, args: unknown): Promise<unknown>
}

export type MercuryToolSources = {
  gate: Pick<AvatarGate, 'invoke'> | null
  reads: readonly MercuryResourceRead[]
  operations: readonly MercuryProposalOperation[]
  proposals: MercuryProposalService
  /** Plans of several related proposals under one approval; offered to the Avatar only. */
  plans?: MercuryPlanService | null
  /** What a bot may do on the assignments it carries; offered to bots only. */
  assignments?: readonly MercuryAssignmentTool[]
}

const proposalIdArgs = z.object({ proposalId: z.string().min(1) }).strict()
const planIdArgs = z.object({ planId: z.string().min(1) }).strict()

/** Every tool `role` is offered, in a fixed order, so the grant's digests are stable per build. */
export function mercuryToolCatalog(
  role: MercuryToolRole,
  sources: MercuryToolSources
): MercuryBridgeTool[] {
  const tools: MercuryBridgeTool[] = []
  const gate = sources.gate
  if (gate !== null) {
    for (const verb of gateReadVerbs(role)) {
      const tool = gateReadTool(verb, gate)
      if (tool !== null) {
        tools.push(tool)
      }
    }
  }
  for (const read of sources.reads.filter((entry) => entry.roles.includes(role))) {
    tools.push({
      name: `quirky_${read.name}`,
      description: read.description,
      inputSchema: jsonSchema(read.args),
      kind: 'read',
      run: async (caller, args) => read.read(caller, parseArgs(read.args, args))
    })
  }
  for (const operation of sources.operations.filter((entry) => entry.roles.includes(role))) {
    tools.push({
      name: `quirky_${operation.name}_propose`,
      description: operation.description,
      inputSchema: jsonSchema(operation.args),
      kind: 'propose',
      run: async (caller, args) => sources.proposals.propose(caller, operation.name, args)
    })
  }
  if (sources.operations.some((entry) => entry.roles.includes(role))) {
    tools.push(
      proposalTool(
        'quirky_proposal_get',
        'Read one of your proposals: its status, the exact change and, once decided, the outcome. A stale outcome carries the fresh diff.',
        'read',
        (caller, id) => sources.proposals.get(caller, id)
      ),
      proposalTool(
        'quirky_proposal_retry',
        'Propose a rejected, expired, stale or refused proposal again against the record as it is now. It needs a fresh approval.',
        'propose',
        (caller, id) => sources.proposals.retry(caller, id)
      ),
      proposalTool(
        'quirky_proposal_restore',
        'Propose returning what an applied proposal changed to how it was before. It needs a fresh approval.',
        'propose',
        (caller, id) => sources.proposals.restore(caller, id)
      )
    )
  }
  if (role === 'bot') {
    for (const tool of sources.assignments ?? []) {
      tools.push({
        name: tool.name,
        description: tool.description,
        inputSchema: jsonSchema(tool.args),
        kind: 'assignment',
        run: async (caller, args) => tool.run(caller, args)
      })
    }
  }
  const plans = sources.plans
  if (plans && role === 'avatar') {
    tools.push(
      {
        name: 'quirky_plan_propose',
        description:
          'Propose several related changes as one plan you approve once, such as a bot, its pipeline and its schedule. Items apply in order; an item whose dependency fails is skipped, and an existing resource is kept instead of proposed again.',
        inputSchema: jsonSchema(mercuryPlanArgs),
        kind: 'propose',
        run: async (caller, args) => plans.propose(caller, args)
      },
      {
        name: 'quirky_plan_get',
        description:
          "Read one of your plans: each item's status and outcome. Retry or restore one item with quirky_proposal_retry or quirky_proposal_restore.",
        inputSchema: jsonSchema(planIdArgs),
        kind: 'read',
        run: async (caller, args) => plans.get(caller, parseArgs(planIdArgs, args).planId)
      }
    )
  }
  return tools.filter(exposable)
}

/** The tools a chat with `scope` is granted: none, the reads, or everything. */
export function mercuryScopedTools(
  tools: readonly MercuryBridgeTool[],
  scope: MercuryToolScope
): MercuryBridgeTool[] {
  if (scope === 'none') {
    return []
  }
  return scope === 'read' ? tools.filter((tool) => tool.kind === 'read') : [...tools]
}

/**
 * The grant that offers exactly `tools` from the profile's MCP endpoint, each pinned. `revision`
 * rises with every bind, so a rebind with a different scope or catalog replaces the binding
 * instead of conflicting with it.
 */
export function mercuryToolGrant(
  role: MercuryToolRole,
  tools: readonly MercuryBridgeTool[],
  revision: number
): MercuryPolicyGrant {
  return {
    policyId: `quirky-mercury-${role}`,
    revision,
    actor: 'quirky-host',
    role,
    tools: tools.map((tool) => ({
      name: exposedName(tool),
      source: 'mcp:profile',
      schemaDigest: mercuryToolSchemaDigest(
        mercuryMcpToolDefinition(MERCURY_TOOL_PREFIX, {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema
        })
      ),
      required: true
    }))
  }
}

export function exposedName(tool: Pick<MercuryBridgeTool, 'name'>): string {
  return `${MERCURY_TOOL_PREFIX}__${tool.name}`
}

function gateReadVerbs(role: MercuryToolRole): AvatarVerb[] {
  const verbs: readonly AvatarVerb[] = role === 'avatar' ? AVATAR_VERBS : BOT_VERBS
  return verbs.filter((verb) => verb.effect === 'read' && !GATE_META_VERBS.has(verb.name))
}

function gateReadTool(
  verb: AvatarVerb,
  gate: Pick<AvatarGate, 'invoke'>
): MercuryBridgeTool | null {
  const args = jsonSchema(verb.args)
  const input = z.object({ args: z.unknown(), host: z.string().min(1).optional() }).strict()
  return {
    name: `quirky_read_${verb.name.replace(/[^A-Za-z0-9_-]/g, '_')}`,
    description: verb.summary,
    inputSchema: {
      type: 'object',
      properties: {
        args,
        host: {
          type: 'string',
          minLength: 1,
          description: 'A paired host id; omit it for this host.'
        }
      },
      required: ['args'],
      additionalProperties: false
    },
    kind: 'read',
    run: async (caller, raw) => {
      const parsed = input.safeParse(raw)
      if (!parsed.success) {
        throw new MercuryToolRefusal('invalid_args', 'Pass the verb args under `args`.')
      }
      const outcome = await gate.invoke(caller.sessionId, {
        verb: verb.name,
        args: parsed.data.args ?? {},
        ...(parsed.data.host === undefined ? {} : { host: parsed.data.host })
      })
      return outcome.result
    }
  }
}

function proposalTool(
  name: string,
  description: string,
  kind: MercuryBridgeTool['kind'],
  run: (caller: MercuryToolCaller, proposalId: string) => unknown
): MercuryBridgeTool {
  return {
    name,
    description,
    inputSchema: jsonSchema(proposalIdArgs),
    kind,
    run: async (caller, args) => run(caller, parseArgs(proposalIdArgs, args).proposalId)
  }
}

function parseArgs<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad args.')
  }
  return parsed.data
}

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })
  return Object.fromEntries(Object.entries(json).filter(([key]) => key !== '$schema'))
}

/** A tool the gateway can expose and pin: a valid name, and a schema canonical JSON can digest. */
function exposable(tool: MercuryBridgeTool): boolean {
  if (!TOOL_NAME.test(tool.name) || exposedName(tool).length > MAX_EXPOSED_NAME) {
    return false
  }
  try {
    canonicalMercuryJson(tool.inputSchema)
    return true
  } catch {
    return false
  }
}
