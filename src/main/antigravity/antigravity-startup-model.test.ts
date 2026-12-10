import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC, acpLaunchSpecForProgram } from '../acp/acp-launch-specs'
import { AcpStructuredOptions } from '../acp/acp-structured-options'
import type { SessionConfigOption } from '../acp/generated/acp-protocol.generated'
import { antigravityNativeStore } from './antigravity-conversation-store'
import * as login from './antigravity-isolated-login'
import {
  antigravityConversationCursor,
  configureAntigravityStartupModel
} from './antigravity-startup-model'

function startup() {
  const spec = acpLaunchSpecForProgram(ANTIGRAVITY_LAUNCH_SPEC, '/test/agy')
  const availableModels = [
    { modelId: 'model-a-low', name: 'Model A (Low)' },
    { modelId: 'model-b-high', name: 'Model B (High)' }
  ]
  let configOptions: SessionConfigOption[] = [
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'model-a',
      options: [
        { value: 'model-a', name: 'Model A' },
        { value: 'model-b', name: 'Model B' }
      ]
    },
    {
      type: 'select',
      id: 'effort',
      name: 'Thinking level',
      category: 'thought_level',
      currentValue: 'low',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' }
      ]
    }
  ]
  const options = new AcpStructuredOptions()
  options.adoptSession({ configOptions }, 'new')
  const connection = {
    setConfigOption: vi.fn(async (key: string, value: string) => {
      configOptions = configOptions.map((option) =>
        option.type === 'select' && option.id === key ? { ...option, currentValue: value } : option
      )
      return { configOptions }
    }),
    setModel: vi.fn(async () => ({}))
  }
  const launch = {
    spec,
    command: '/test/agy',
    args: [],
    cwd: '/workspace',
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  }
  return { launch, availableModels, connection, options, started: 'new' as const, timeoutMs: 1000 }
}

it('uses the host setting and its model-ID effort on an unpicked new chat', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-model-test-'))
  const homeSpy = vi.spyOn(login, 'antigravityExecutionHome').mockReturnValue(home)
  try {
    const canonical = antigravityNativeStore(home)
    await mkdir(canonical, { recursive: true })
    await writeFile(
      join(canonical, 'settings.json'),
      '{"model":"Model B (High)","toolPermission":"always-proceed"}'
    )
    const input = startup()
    expect(await configureAntigravityStartupModel(input)).toBe(
      antigravityConversationCursor('native', { model: 'model-b', effort: 'high' })
    )
    expect(input.options.messageDefault()).toMatchObject({ model: 'model-b', effort: 'high' })
    expect(input.options.configuredDefault()).toMatchObject({ modelId: 'model-b', effort: 'high' })
    expect(input.connection.setConfigOption.mock.calls).toEqual([
      ['model', 'model-b'],
      ['effort', 'high']
    ])
  } finally {
    homeSpy.mockRestore()
    await rm(home, { recursive: true, force: true })
  }
})

it('keeps the recorded choice on replacement and fails when the new account no longer lists it', async () => {
  const input = startup()
  const resume = {
    sessionId: 'prior',
    key: 'prior',
    mayBeUnsaved: () => false,
    unannouncedLosses: () => []
  }
  const restore = (model: string) =>
    configureAntigravityStartupModel({
      ...input,
      launch: {
        ...input.launch,
        resume: {
          ...resume,
          cursor: antigravityConversationCursor('native', { model, effort: 'high' })
        }
      }
    })
  await restore('model-b')
  expect(input.options.reported()).toMatchObject({ model: 'model-b', effort: 'high' })
  await expect(restore('retired-model')).rejects.toThrow('unavailable on this account')
  expect(input.options.reported()).toMatchObject({ model: 'model-b', effort: 'high' })
})
