// Automations as the Avatar proposes them. A new automation is always created paused and only your
// owner enables it; prechecks, agent arguments and launch overrides make Quirky run something, so
// only your owner sets them in the automation editor.

import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Automation } from '../../shared/automations-types'
import { AutomationSchedule, TuiAgent } from '../../shared/rpc-contract/automation-params'
import { isKnownTimeZone } from '../../shared/automation-timezone'
import {
  MercuryToolRefusal,
  type MercuryApplyResult,
  type MercuryProposalOperation,
  type MercuryProposalPlan,
  type MercuryRecovery
} from './mercury-tool-contract'
import { mercuryTextDiff } from './mercury-text-diff'

export type MercuryAutomationPort = {
  list(): Automation[]
  /** The runtime's own create, which returns the first record for a repeated creation key. */
  create(
    input: AutomationCreateFields & { creationKey: string; dtstart: number; enabled: false }
  ): Promise<Automation>
  update(id: string, updates: AutomationEditFields): Promise<Automation>
  remove(id: string): Promise<void>
}

/** Fields that run something or let something run; only your owner sets them. */
const OWNER_ONLY = [
  'enabled',
  'precheck',
  'extraAgentArgs',
  'launchOverrides',
  'setupDecision',
  'approvedSetupHash',
  'reuseSession',
  'launchSurface',
  'destination'
]

const editFields = {
  name: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(20_000),
  rrule: AutomationSchedule,
  timezone: z.string().min(1).refine(isKnownTimeZone, 'Unknown time zone.')
}
const createFields = z
  .object({
    ...editFields,
    timezone: editFields.timezone.optional(),
    agentId: TuiAgent,
    repo: z.string().min(1).optional(),
    workspace: z.string().min(1).optional(),
    workspaceMode: z.enum(['existing', 'new_per_run']).optional(),
    baseBranch: z.string().min(1).optional()
  })
  .strict()
type AutomationCreateFields = z.infer<typeof createFields>
const editSchema = z
  .object({
    name: editFields.name.optional(),
    prompt: editFields.prompt.optional(),
    rrule: editFields.rrule.optional(),
    timezone: editFields.timezone.optional()
  })
  .strict()
type AutomationEditFields = z.infer<typeof editSchema>

const createPayload = z.union([
  createFields.extend({ creationKey: z.string(), dtstart: z.number().int() }).strict(),
  z.object({ delete: z.literal(true) }).strict()
])

const RUN_FIELDS: ReadonlySet<string> = new Set(['nextRunAt', 'lastRunAt', 'updatedAt'])

export function mercuryAutomationOperations(
  port: MercuryAutomationPort
): MercuryProposalOperation[] {
  return [automationCreate(port), automationUpdate(port)]
}

/** The definition's revision: a run moving its next or last time never stales a change. */
export function mercuryAutomationRevision(automation: Automation): string {
  const definition = Object.fromEntries(
    Object.entries(automation).filter(([key]) => !RUN_FIELDS.has(key))
  )
  return `rev:${createHash('sha256').update(JSON.stringify(definition)).digest('hex')}`
}

function automationCreate(port: MercuryAutomationPort): MercuryProposalOperation {
  const byKey = (key: string) => port.list().find((entry) => entry.creationKey === key) ?? null
  const plan = (payload: z.infer<typeof createPayload>, key: string): MercuryProposalPlan => {
    if ('delete' in payload) {
      const existing = byKey(key)
      return automationPlan(
        key,
        existing === null ? 'absent' : mercuryAutomationRevision(existing),
        payload,
        existing === null ? [] : [`Delete the automation ${existing.name}.`],
        `delete the automation ${existing?.name ?? key}`
      )
    }
    return automationPlan(
      key,
      'absent',
      payload,
      [
        `Create the automation ${payload.name}, paused until you enable it.`,
        `Agent: ${payload.agentId}`,
        `Schedule: ${payload.rrule} (${payload.timezone ?? 'local time'})`,
        ...(payload.repo === undefined ? [] : [`Repository: ${payload.repo}`]),
        ...(payload.workspace === undefined ? [] : [`Workspace: ${payload.workspace}`]),
        'Prompt:',
        ...mercuryTextDiff('', payload.prompt)
      ],
      `create the automation ${payload.name}`
    )
  }
  return {
    name: 'automation_create',
    description:
      'Propose a scheduled automation. It is created paused; your owner reviews and enables it. Inside a plan, one with the same name is kept instead.',
    roles: ['avatar'],
    args: createFields,
    sensitiveFields: OWNER_ONLY,
    existing: (_caller, args) => {
      const found = port.list().find((entry) => entry.name === args.name)
      return found === undefined
        ? null
        : {
            target: { kind: 'automation', id: found.creationKey ?? found.id },
            revision: mercuryAutomationRevision(found),
            record: { id: found.id, name: found.name }
          }
    },
    plan: (_caller, args) => {
      const key = `mercury-${randomUUID()}`
      return plan({ ...createFields.parse(args), creationKey: key, dtstart: Date.now() }, key)
    },
    replan: (_caller, target, payload) => plan(parsed(createPayload, payload), target.id),
    apply: async (actor, target, baseRevision, payload): Promise<MercuryApplyResult> => {
      const change = createPayload.safeParse(payload)
      if (!change.success || actor.role !== 'avatar') {
        return { state: 'refused', reason: 'Only the Avatar proposes automations.' }
      }
      const existing = byKey(target.id)
      if ('delete' in change.data) {
        if (existing === null || mercuryAutomationRevision(existing) !== baseRevision) {
          return {
            state: 'stale',
            revision: existing === null ? 'absent' : mercuryAutomationRevision(existing),
            freshDiff: []
          }
        }
        await port.remove(existing.id)
        return { state: 'applied', revision: 'absent', rollback: {} }
      }
      if (existing !== null || baseRevision !== 'absent') {
        return {
          state: 'stale',
          revision: existing === null ? 'absent' : mercuryAutomationRevision(existing),
          freshDiff: []
        }
      }
      const created = await port.create({ ...change.data, enabled: false })
      return {
        state: 'applied',
        revision: mercuryAutomationRevision(created),
        rollback: { delete: true }
      }
    },
    recover: async (target): Promise<MercuryRecovery> => {
      const existing = byKey(target.id)
      return existing === null
        ? { state: 'not_applied' }
        : {
            state: 'applied',
            result: {
              state: 'applied',
              revision: mercuryAutomationRevision(existing),
              rollback: { delete: true }
            }
          }
    }
  }
}

function automationUpdate(port: MercuryAutomationPort): MercuryProposalOperation {
  const find = (id: string) => port.list().find((entry) => entry.id === id) ?? null
  const plan = (automation: Automation, changes: AutomationEditFields): MercuryProposalPlan => {
    const payload: Record<string, unknown> = {}
    const diff: string[] = []
    for (const key of ['name', 'rrule', 'timezone'] as const) {
      const value = changes[key]
      if (value !== undefined && value !== automation[key]) {
        payload[key] = value
        diff.push(`${key}: ${JSON.stringify(automation[key])} -> ${JSON.stringify(value)}`)
      }
    }
    if (changes.prompt !== undefined && changes.prompt !== automation.prompt) {
      payload.prompt = changes.prompt
      diff.push('Prompt:', ...mercuryTextDiff(automation.prompt, changes.prompt))
    }
    return automationPlan(
      automation.id,
      mercuryAutomationRevision(automation),
      payload,
      diff,
      `change the automation ${automation.name}`
    )
  }
  return {
    name: 'automation_update',
    description:
      "Propose a change to an automation's name, prompt or schedule. Enabling it and anything it runs stay with your owner.",
    roles: ['avatar'],
    args: editSchema.extend({
      id: z.string().min(1),
      baseRevision: z.string().min(1).describe('The revision of the automation you read.')
    }),
    sensitiveFields: OWNER_ONLY,
    plan: (_caller, args) => {
      const automation = find(String(args.id))
      if (automation === null) {
        throw new MercuryToolRefusal('not_found', `No automation ${String(args.id)} exists.`)
      }
      const revision = mercuryAutomationRevision(automation)
      if (args.baseRevision !== revision) {
        throw new MercuryToolRefusal('stale_revision', 'The automation changed; read it again.', {
          revision
        })
      }
      return plan(automation, editSchema.parse(pick(args)))
    },
    replan: (_caller, target, payload) => {
      const automation = find(target.id)
      if (automation === null) {
        throw new MercuryToolRefusal('not_found', `No automation ${target.id} exists.`)
      }
      return plan(automation, parsed(editSchema, payload))
    },
    apply: async (_actor, target, baseRevision, payload): Promise<MercuryApplyResult> => {
      const changes = editSchema.safeParse(payload)
      const automation = find(target.id)
      if (!changes.success || automation === null) {
        return { state: 'refused', reason: 'That automation or change no longer exists.' }
      }
      const revision = mercuryAutomationRevision(automation)
      if (revision !== baseRevision) {
        return { state: 'stale', revision, freshDiff: plan(automation, changes.data).diff }
      }
      const rollback = Object.fromEntries(
        EDIT_KEYS.filter((key) => changes.data[key] !== undefined).map((key) => [
          key,
          automation[key]
        ])
      )
      const updated = await port.update(automation.id, changes.data)
      return { state: 'applied', revision: mercuryAutomationRevision(updated), rollback }
    }
  }
}

function automationPlan(
  id: string,
  baseRevision: string,
  payload: Record<string, unknown>,
  diff: string[],
  summary: string
): MercuryProposalPlan {
  return {
    target: { kind: 'automation', id },
    baseRevision,
    payload,
    summary,
    affected: [`automation ${id}`],
    permissionChanges: [],
    diff,
    projected: { id }
  }
}

const EDIT_KEYS = ['name', 'prompt', 'rrule', 'timezone'] as const

function pick(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    EDIT_KEYS.filter((key) => args[key] !== undefined).map((key) => [key, args[key]])
  )
}

function parsed<T>(schema: z.ZodType<T>, payload: Record<string, unknown>): T {
  const result = schema.safeParse(payload)
  if (!result.success) {
    throw new MercuryToolRefusal('invalid_args', 'That change no longer validates.')
  }
  return result.data
}
