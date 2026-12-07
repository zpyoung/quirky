import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AvatarRpcVerb, PreparedAvatarCall } from './avatar-verb-definition'
import { AVATAR_VERBS, findAvatarVerb } from './avatar-verbs'

const SENTINEL_COMMAND = 'pnpm test -- --sentinel'
const FORBIDDEN_FIELD =
  /^(env|cwd)$|Env$|agentArgs|startupCommand|launchCommand|launchConfig|launchOverrides|sessionOptions|executable/i
const CAP_FIELDS = new Set([
  'caps',
  'maxIterations',
  'maxActiveMinutes',
  'maxCostUsd',
  'addIterations'
])

type JsonSchemaNode = Record<string, unknown>
type Field = { path: string; name: string; schema: JsonSchemaNode }

function isNode(value: unknown): value is JsonSchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Every named property anywhere in a verb's args schema, with its dotted path. */
function fieldsOf(verb: { args: z.ZodType }): Field[] {
  const fields: Field[] = []
  const visit = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, path))
      return
    }
    if (!isNode(node)) {
      return
    }
    if (isNode(node.properties)) {
      for (const [name, child] of Object.entries(node.properties)) {
        if (isNode(child)) {
          fields.push({ path: `${path}${name}`, name, schema: child })
        }
        visit(child, `${path}${name}.`)
      }
    }
    for (const key of ['items', 'anyOf', 'oneOf', 'allOf', 'additionalProperties']) {
      visit(node[key], path)
    }
  }
  visit(z.toJSONSchema(verb.args, { io: 'input', unrepresentable: 'any' }), '')
  return fields
}

function rpcVerb(name: string): AvatarRpcVerb {
  const verb = findAvatarVerb(name)
  if (verb?.binding !== 'rpc') {
    throw new Error(`${name} must be an RPC verb`)
  }
  return verb
}

function prepare(name: string, args: unknown): PreparedAvatarCall {
  const result = rpcVerb(name).prepare(args, 'local')
  if (!result.ok) {
    throw result.error
  }
  return result.call
}

const check = { command: SENTINEL_COMMAND, timeoutSeconds: 60, runWhen: 'every-iteration' }
const budget = { wallClockActiveMs: null, turns: null }

// one call per verb whose args can carry a command, each carrying the sentinel command
const COMMAND_SAMPLES: Record<string, unknown> = {
  'loops:create': {
    worktreeId: 'wt-1',
    name: 'until green',
    agent: 'claude',
    preset: 'until-done',
    config: {
      promptSource: { kind: 'repeat', body: 'Make the tests pass' },
      pacing: { kind: 'on-idle' },
      sessionPolicy: 'fresh',
      done: { check },
      caps: { maxIterations: 10 },
      noProgress: true,
      checkpointCommits: false,
      askBeforeNext: false,
      resumeAtLimitReset: false
    }
  },
  'loops:edit': { loopId: 'loop-1', patch: { done: { check } } },
  'heimdall:enroll': {
    kind: 'objective',
    repoId: 'repo-1',
    worktreeId: 'wt-1',
    objectiveText: 'Ship the billing export',
    tier: 'standard',
    landingBar: 'pushed-ref',
    maxConcurrency: 1,
    writeTerritory: ['**'],
    gates: [{ name: 'tests', command: SENTINEL_COMMAND, timeoutSeconds: 60 }],
    budget
  },
  'automation.create': {
    name: 'nightly',
    prompt: 'Triage new issues',
    agentId: 'claude',
    rrule: 'FREQ=DAILY',
    dtstart: 1_800_000_000_000,
    precheck: { command: SENTINEL_COMMAND }
  },
  'automation.update': { id: 'auto-1', updates: { precheck: { command: SENTINEL_COMMAND } } }
}

describe('avatar verb args', () => {
  it('have no agent-argument, launch-command, env or cwd field', () => {
    const forbidden = AVATAR_VERBS.flatMap((verb) =>
      fieldsOf(verb)
        .filter((field) => FORBIDDEN_FIELD.test(field.name))
        .map((field) => `${verb.name}: ${field.path}`)
    )

    expect(forbidden).toEqual([])
  })

  it('report every command-bearing field through shellCommands', () => {
    const verbsWithCommands = AVATAR_VERBS.filter((verb) =>
      fieldsOf(verb).some((field) => field.name === 'command' && field.schema.type === 'string')
    ).map((verb) => verb.name)

    expect([...verbsWithCommands].sort()).toEqual(Object.keys(COMMAND_SAMPLES).sort())
    for (const [name, args] of Object.entries(COMMAND_SAMPLES)) {
      expect(prepare(name, args).shellCommands, name).toContain(SENTINEL_COMMAND)
    }
  })

  it('give loops:edit and loops:resume no way to raise a cap', () => {
    for (const name of ['loops:edit', 'loops:resume']) {
      expect(fieldsOf(rpcVerb(name)).filter((field) => CAP_FIELDS.has(field.name))).toEqual([])
    }
    expect(
      rpcVerb('loops:edit').prepare(
        { loopId: 'loop-1', patch: { caps: { maxIterations: 99 } } },
        'local'
      ).ok
    ).toBe(false)
    expect(
      rpcVerb('loops:resume').prepare({ loopId: 'loop-1', addIterations: 5 }, 'local').ok
    ).toBe(false)
  })
})

describe('scopeChange', () => {
  it('is true for loop done and goal edits, and false for other loop edits', () => {
    const scopeChangeOf = (patch: Record<string, unknown>): boolean =>
      prepare('loops:edit', { loopId: 'loop-1', patch }).scopeChange({})

    expect(scopeChangeOf({ done: { evaluator: { condition: 'All docs pages render' } } })).toBe(
      true
    )
    expect(scopeChangeOf({ promptSource: { kind: 'repeat', body: 'A different goal' } })).toBe(true)
    expect(scopeChangeOf({ askBeforeNext: true, name: 'renamed' })).toBe(false)
  })

  it('is true for automation prompt and schedule edits, and false for other automation edits', () => {
    const scopeChangeOf = (updates: Record<string, unknown>): boolean =>
      prepare('automation.update', { id: 'auto-1', updates }).scopeChange({})

    expect(scopeChangeOf({ prompt: 'Also close stale issues' })).toBe(true)
    expect(scopeChangeOf({ rrule: 'FREQ=HOURLY' })).toBe(true)
    expect(scopeChangeOf({ dtstart: 1_800_000_000_000 })).toBe(true)
    expect(scopeChangeOf({ timezone: 'Europe/Paris' })).toBe(true)
    expect(scopeChangeOf({ name: 'renamed', enabled: false })).toBe(false)
  })
})
