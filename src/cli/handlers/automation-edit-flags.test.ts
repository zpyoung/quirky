import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTOMATION_COMMAND_SPECS } from '../specs/automations'
import { normalizeCommandPositionals, parseArgs, specPaths } from '../args'
import type { HandlerContext } from '../dispatch'
import type { RuntimeClient } from '../runtime-client'
import type { Automation, AutomationPrecheck } from '../../shared/automations-types'
import { AutomationUpdate } from '../../shared/rpc-contract/automation-params'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import { AUTOMATION_HANDLERS } from './automations'

const PRECHECK: AutomationPrecheck = { command: 'gh pr list', timeoutSeconds: 120 }

function savedAutomation(precheck: AutomationPrecheck | null): Automation {
  return {
    id: 'auto_1',
    name: 'Nightly',
    prompt: 'Tidy the repo',
    precheck,
    agentId: 'claude',
    projectId: 'acme/notes',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 0,
    enabled: true,
    nextRunAt: 0,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

function parseFlags(argv: string[]): HandlerContext['flags'] {
  const paths = AUTOMATION_COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  return normalizeCommandPositionals(
    AUTOMATION_COMMAND_SPECS,
    parseArgs(argv, paths, AUTOMATION_COMMAND_SPECS)
  ).flags
}

type EditResult = { calls: string[]; updates: Record<string, unknown> | undefined }

async function edit(argv: string[], current: Automation, result: EditResult): Promise<void> {
  const call = vi.fn(async (method: string, payload: unknown) => {
    result.calls.push(method)
    if (method === 'automation.show') {
      return { result: { automation: current } }
    }
    if (method === 'automation.update') {
      // Round-trip through JSON and the host schema, as the runtime does.
      result.updates = AutomationUpdate.parse(JSON.parse(JSON.stringify(payload))).updates
      return { result: { automation: current } }
    }
    return { result: {} }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the edit handler only calls client.call and reads isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  await AUTOMATION_HANDLERS['automations edit']({
    flags: parseFlags(argv),
    client,
    cwd: '/tmp',
    json: true,
    rawArgs: argv
  })
}

function newResult(): EditResult {
  return { calls: [], updates: undefined }
}

describe('automations edit', () => {
  beforeEach(() => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  describe('--precheck', () => {
    it('keeps the saved timeout when the edit repeats only the command', async () => {
      const result = newResult()
      await edit(
        ['automations', 'edit', 'auto_1', '--precheck', 'gh pr list'],
        savedAutomation(PRECHECK),
        result
      )
      expect(result.updates?.precheck).toEqual({ command: 'gh pr list', timeoutSeconds: 120 })
    })

    it('retimes the saved command when only --precheck-timeout is passed', async () => {
      const result = newResult()
      await edit(
        ['automations', 'edit', 'auto_1', '--precheck-timeout', '300'],
        savedAutomation(PRECHECK),
        result
      )
      expect(result.updates?.precheck).toEqual({ command: 'gh pr list', timeoutSeconds: 300 })
    })

    it('leaves the precheck untouched when neither flag is passed', async () => {
      const result = newResult()
      await edit(
        ['automations', 'edit', 'auto_1', '--name', 'Nightly'],
        savedAutomation(PRECHECK),
        result
      )
      expect(result.updates).toBeDefined()
      expect(result.updates).not.toHaveProperty('precheck')
    })

    it('uses the default timeout only for a command that had none saved', async () => {
      const result = newResult()
      await edit(
        ['automations', 'edit', 'auto_1', '--precheck', 'gh pr list'],
        savedAutomation(null),
        result
      )
      expect(result.updates?.precheck).toEqual({ command: 'gh pr list', timeoutSeconds: 60 })
    })

    it('still clears the precheck when the command is empty', async () => {
      const result = newResult()
      await edit(
        ['automations', 'edit', 'auto_1', '--precheck', ''],
        savedAutomation(PRECHECK),
        result
      )
      expect(result.updates?.precheck).toBeNull()
    })

    it('refuses --precheck-timeout alone when no precheck is saved', async () => {
      await expect(
        edit(
          ['automations', 'edit', 'auto_1', '--precheck-timeout', '300'],
          savedAutomation(null),
          newResult()
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringMatching(/--precheck-timeout requires --precheck/)
      })
    })

    it.each([
      [['--precheck'], '--precheck requires a command'],
      [['--precheck', 'gh pr list', '--precheck-timeout', '601'], 'at most 600 seconds']
    ])('rejects malformed flags %j before reading the automation', async (args, message) => {
      const result = newResult()
      await expect(
        edit(['automations', 'edit', 'auto_1', ...args], savedAutomation(PRECHECK), result)
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: expect.stringContaining(message)
      })
      expect(result.calls).toEqual([])
    })
  })

  describe('--base-branch', () => {
    it.each([
      { input: 'an empty', args: ['--base-branch='], expected: null },
      { input: 'a whitespace-only', args: ['--base-branch', '   '], expected: null },
      { input: 'a padded', args: ['--base-branch', ' main '], expected: 'main' }
    ])('sends $expected for $input value', async ({ args, expected }) => {
      const result = newResult()
      await edit(['automations', 'edit', 'auto_1', ...args], savedAutomation(null), result)
      expect(result.updates).toHaveProperty('baseBranch', expected)
    })
  })

  describe('--provider pi-bolt', () => {
    it('stores the registered id paired with a chat surface, through the host schema', async () => {
      const result = newResult()
      await edit(
        ['automations', 'edit', 'auto_1', '--provider', 'pi-bolt'],
        savedAutomation(null),
        result
      )
      expect(result.updates).toMatchObject({
        agentId: PI_BOLT_AGENT_ID,
        launchSurface: 'chat'
      })
    })

    it('refuses an unknown provider before reading the automation', async () => {
      const result = newResult()
      await expect(
        edit(
          ['automations', 'edit', 'auto_1', '--provider', 'other-p0123456789'],
          savedAutomation(null),
          result
        )
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'Unknown provider: other-p0123456789'
      })
      expect(result.calls).toEqual([])
    })
  })

  describe('--prompt', () => {
    it.each([
      ['--prompt', '   '],
      ['--prompt', '\n\t']
    ])('rejects whitespace-only prompts (%j)', async (...args) => {
      const result = newResult()
      await expect(
        edit(['automations', 'edit', 'auto_1', ...args], savedAutomation(null), result)
      ).rejects.toMatchObject({ code: 'invalid_argument' })
      expect(result.calls).toEqual([])
    })

    it('keeps the saved prompt for an empty --prompt=', async () => {
      const result = newResult()
      await edit(['automations', 'edit', 'auto_1', '--prompt='], savedAutomation(null), result)
      expect(result.updates).not.toHaveProperty('prompt')
    })
  })
})
