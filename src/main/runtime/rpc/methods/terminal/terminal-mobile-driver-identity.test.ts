import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { TERMINAL_SEND_METHODS } from './terminal-send-method'
import { TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS } from './terminal-viewport-methods'

const SECRET_BEARER_TOKEN = 'secret-bearer-token-do-not-leak-0123456789abcdef'

describe('mobile terminal driver identity boundary', () => {
  it('replaces mobile bearer-token client.id with pairedDeviceId before publishing driver state', async () => {
    const runtime = new QuirkyRuntimeService()
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.registerPty('pty-1', 'wt-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test registers a PTY and reads its runtime handle.
    const internals = runtime as unknown as {
      issuePtyHandle: (pty: unknown) => string
      ptysById: Map<string, unknown>
    }
    const handle = internals.issuePtyHandle(internals.ptysById.get('pty-1'))
    const dispatcher = new RpcDispatcher({
      runtime,
      methods: [...TERMINAL_SEND_METHODS, ...TERMINAL_VIEWPORT_METHODS_BEFORE_STREAMS]
    })

    const observedDrivers: unknown[] = []
    const unsubscribe = runtime.subscribeToDriverChanges('pty-1', (driver) => {
      observedDrivers.push(driver)
    })

    try {
      await runtime.handleMobileSubscribe('pty-1', 'dev-mobile-1', { cols: 80, rows: 24 })
      const response = await dispatcher.dispatch(
        {
          id: 'req-1',
          authToken: '',
          method: 'terminal.send',
          params: {
            terminal: handle,
            text: 'ls\r',
            client: { id: SECRET_BEARER_TOKEN, type: 'mobile' }
          }
        },
        {
          callerScope: { kind: 'mobile', delegated: false },
          pairedDeviceId: 'dev-mobile-1',
          clientId: SECRET_BEARER_TOKEN,
          clientKind: 'mobile',
          caller: { kind: 'paired-device', deviceId: 'dev-mobile-1' }
        }
      )
      expect(response.ok).toBe(true)
      expect(runtime.getDriver('pty-1')).toEqual({ kind: 'mobile', clientId: 'dev-mobile-1' })
      expect(JSON.stringify(observedDrivers)).not.toContain(SECRET_BEARER_TOKEN)
      expect(observedDrivers).toContainEqual({ kind: 'mobile', clientId: 'dev-mobile-1' })

      runtime.onClientDisconnected('dev-mobile-1')
      expect(runtime.getDriver('pty-1')).toEqual({ kind: 'idle' })
    } finally {
      unsubscribe()
      await runtime.onPtyExit('pty-1', 0)
    }
  })

  it('lets local and paired CLI scripts write without taking the phone’s floor', async () => {
    const runtime = new QuirkyRuntimeService()
    const bytes = vi.fn((_ptyId: string, _data: string) => true)
    runtime.setPtyController({
      write: bytes,
      kill: () => true,
      getForegroundProcess: async () => 'bash'
    })
    runtime.registerPty('pty-floor', 'wt-floor')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: expose the registered test PTY's handle.
    const internals = runtime as unknown as {
      issuePtyHandle: (pty: unknown) => string
      ptysById: Map<string, unknown>
    }
    const handle = internals.issuePtyHandle(internals.ptysById.get('pty-floor'))
    vi.spyOn(runtime, 'resolveLiveLeafForHandle').mockReturnValue({ ptyId: 'pty-floor' })
    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
    try {
      await runtime.handleMobileSubscribe('pty-floor', 'phone', { cols: 80, rows: 24 })
      const request = (id: string, clientId: string, text: string) => ({
        id,
        authToken: '',
        method: 'terminal.send',
        params: { terminal: handle, text, client: { id: clientId, type: 'desktop' } }
      })

      await expect(
        dispatcher.dispatch(request('local', 'quirky-cli', 'local script'), {
          caller: { kind: 'local-cli' }
        })
      ).resolves.toMatchObject({ ok: true, result: { send: { accepted: true } } })
      await expect(
        dispatcher.dispatch(request('paired', 'quirky-cli', 'paired script'), {
          caller: { kind: 'paired-device', deviceId: 'paired-runtime' },
          clientKind: 'runtime'
        })
      ).resolves.toMatchObject({ ok: true, result: { send: { accepted: true } } })
      await expect(
        dispatcher.dispatch(request('desktop', 'desktop-window', 'desktop typing'), {
          caller: { kind: 'desktop' }
        })
      ).resolves.toMatchObject({ ok: true, result: { send: { accepted: false } } })

      // a caller that only borrows the CLI's client id is no script: a phone-kind pair and a
      // desktop window both stay behind the phone's floor
      for (const borrowed of [
        await dispatcher.dispatch(request('phone-pair', 'quirky-cli', 'borrowed by a phone'), {
          caller: { kind: 'paired-device', deviceId: 'paired-phone' },
          clientKind: 'mobile'
        }),
        await dispatcher.dispatch(request('window', 'quirky-cli', 'borrowed by a window'), {
          caller: { kind: 'desktop' }
        })
      ]) {
        expect(JSON.stringify(borrowed)).not.toContain('"accepted":true')
      }

      expect(bytes.mock.calls.map(([, data]) => data)).toEqual(['local script', 'paired script'])
      expect(runtime.getDriver('pty-floor')).toEqual({ kind: 'mobile', clientId: 'phone' })
    } finally {
      await runtime.onPtyExit('pty-floor', 0)
    }
  })
})
