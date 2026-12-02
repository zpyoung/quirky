import { describe, expect, it } from 'vitest'
import { NATIVE_CHAT_SCRATCH_DIR_ENV } from '../native-chat/native-chat-visuals-delivery'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { sealStructuredSessionChild } from '../runtime/structured-session-child-env'
import {
  buildPiRpcLaunch,
  PI_RPC_SESSION_ENV_TO_DELETE,
  PI_RPC_VISUALS_SESSION_ENV_TO_DELETE,
  piRpcSessionlessEnvironment,
  withoutPiCallerEnv
} from './rpc-launch'

const options = { command: 'host-resolved-pi', cwd: '/host/folder', fullAccess: true }
describe('Pi RPC launch', () => {
  it('uses the supplied host binary and folder, and lets Pi choose its own session store', () => {
    expect(buildPiRpcLaunch(options)).toMatchObject({
      command: options.command,
      cwd: options.cwd,
      args: ['--mode', 'rpc']
    })
  })

  it.each([
    '/host/.pi/agent/sessions/session.jsonl',
    'C:\\Users\\dev\\.pi\\agent\\sessions\\session.jsonl'
  ])('passes the native session file unchanged: %s', (sessionFile) => {
    expect(buildPiRpcLaunch({ ...options, sessionFile }).args).toEqual([
      '--mode',
      'rpc',
      '--session',
      sessionFile
    ])
  })

  it('retains selected account and user extension args, but strips inherited pane hook identities after overlays', () => {
    const launch = buildPiRpcLaunch({
      ...options,
      extraArgs: ['--extension', '/host/my extension.ts'],
      ...piRpcSessionlessEnvironment({
        PI_CODING_AGENT_DIR: '/host/account',
        QUIRKY_PANE_KEY: 'other-pane',
        QUIRKY_AGENT_PANE: 'alias'
      })
    })
    const env = resolveProviderChildEnv(launch, {
      QUIRKY_AGENT_HOOK_TOKEN: 'inherited',
      API_KEY: 'retained'
    })
    expect(env).toEqual({ API_KEY: 'retained', PI_CODING_AGENT_DIR: '/host/account' })
    expect(launch.args).toEqual(['--mode', 'rpc', '--extension', '/host/my extension.ts'])
  })

  it('repeats --skill once per skill root, ahead of the session handle', () => {
    expect(
      buildPiRpcLaunch({
        ...options,
        extraArgs: ['--skill', '/bundle/roots', '--skill', '/app/skills'],
        sessionFile: '/host/session.jsonl'
      }).args
    ).toEqual([
      '--mode',
      'rpc',
      '--skill',
      '/bundle/roots',
      '--skill',
      '/app/skills',
      '--session',
      '/host/session.jsonl'
    ])
  })

  it('keeps the scratch folder out of the strips only for a chat that has visuals', () => {
    expect(PI_RPC_SESSION_ENV_TO_DELETE).toContain(NATIVE_CHAT_SCRATCH_DIR_ENV)
    expect(PI_RPC_VISUALS_SESSION_ENV_TO_DELETE).not.toContain(NATIVE_CHAT_SCRATCH_DIR_ENV)
    expect(PI_RPC_VISUALS_SESSION_ENV_TO_DELETE).toEqual(
      PI_RPC_SESSION_ENV_TO_DELETE.filter((key) => key !== NATIVE_CHAT_SCRATCH_DIR_ENV)
    )
  })

  it.each([
    ['--provider', 'anthropic', '--model', 'model-id'],
    ['--provider=anthropic', '--model=model-id'],
    ['--provider=anthropic', '-m', 'model-id'],
    ['--model', 'anthropic/model-id']
  ])('accepts paired model/provider selections: %j', (...extraArgs) => {
    expect(buildPiRpcLaunch({ ...options, extraArgs }).args).toEqual([
      '--mode',
      'rpc',
      ...extraArgs
    ])
  })

  it.each([['--provider', 'anthropic'], ['--provider=anthropic'], ['--model'], ['--model=']])(
    'rejects incomplete provider/model args: %j',
    (...extraArgs) => {
      expect(() => buildPiRpcLaunch({ ...options, extraArgs })).toThrow(/requires/)
    }
  )

  it.each([
    '--mode=json',
    '--print',
    '-p',
    '--no-session',
    '--session=other',
    '--resume',
    '--continue'
  ])('rejects arguments that bypass the chat mode or its session handle: %s', (arg) => {
    expect(() => buildPiRpcLaunch({ ...options, extraArgs: [arg] })).toThrow('conflicts')
  })

  it('rejects a supervised permissions request instead of silently running in full access', () => {
    expect(() => buildPiRpcLaunch({ ...options, fullAccess: false })).toThrow('full access only')
  })

  it('rejects an empty supplied resume handle', () => {
    expect(() => buildPiRpcLaunch({ ...options, sessionFile: '' })).toThrow(
      'requires a session file'
    )
  })

  it('scrubs inherited structured identity and injects only this acquisition identity', () => {
    const inherited = {
      QUIRKY_AGENT_SESSION_ID: 'stale',
      QUIRKY_STRUCTURED_SESSION: '1',
      QUIRKY_TERMINAL_HANDLE: 'structworker_stale',
      QUIRKY_AGENT_SESSION_SPAWN_TOKEN: 'old-token'
    }
    expect(
      resolveProviderChildEnv(
        buildPiRpcLaunch({ ...options, ...piRpcSessionlessEnvironment({}) }),
        inherited
      )
    ).toEqual({})
    // As a structured launch seals it: no caller of its own env, then this session's identity.
    const childEnv = resolveProviderChildEnv(
      buildPiRpcLaunch({
        ...options,
        ...sealStructuredSessionChild({
          sessionId: 'this-session',
          spawnToken: 'this-token',
          env: withoutPiCallerEnv(inherited),
          inheritedEnvToDelete: PI_RPC_SESSION_ENV_TO_DELETE
        })
      }),
      inherited
    )
    expect(childEnv).toMatchObject({
      QUIRKY_AGENT_SESSION_ID: 'this-session',
      QUIRKY_STRUCTURED_SESSION: '1',
      QUIRKY_AGENT_SESSION_SPAWN_TOKEN: 'this-token'
    })
    expect(childEnv).not.toHaveProperty('QUIRKY_TERMINAL_HANDLE')
  })
})
