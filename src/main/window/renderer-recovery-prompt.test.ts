import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { ensureMainI18n, mainI18n } from '../i18n/main-i18n'
import {
  presentRendererRecoveryPrompt,
  type RendererRecoveryPromptDeps
} from './renderer-recovery-prompt'

vi.mock('electron', () => ({ app: { getLocale: () => 'en-US' } }))

function harness(overrides: Partial<RendererRecoveryPromptDeps> & { responses?: number[] } = {}): {
  run: () => Promise<void>
  shown: MessageBoxOptions[]
  reload: ReturnType<typeof vi.fn>
  quit: ReturnType<typeof vi.fn>
} {
  const { responses = [0], ...rest } = overrides
  const shown: MessageBoxOptions[] = []
  const reload = vi.fn()
  const quit = vi.fn()
  const deps: RendererRecoveryPromptDeps = {
    recentRecoveryCount: 4,
    isQuitting: () => false,
    showMessageBox: async (options: MessageBoxOptions): Promise<MessageBoxReturnValue> => {
      shown.push(options)
      return {
        response: responses[Math.min(shown.length - 1, responses.length - 1)],
        checkboxChecked: false
      }
    },
    reload,
    quit,
    ...rest
  }
  return { run: () => presentRendererRecoveryPrompt(deps), shown, reload, quit }
}

describe('presentRendererRecoveryPrompt', () => {
  beforeEach(async () => {
    await ensureMainI18n()
    await mainI18n.changeLanguage('en')
  })

  afterEach(() => {
    mainI18n.removeResourceBundle('en', 'translation')
  })

  it('interpolates the recovery count', async () => {
    const { run, shown } = harness({ recentRecoveryCount: 7 })
    await run()
    expect(shown[0].detail).toContain('Quirky tried to recover 7 times in a row')
    expect(shown[0].detail).not.toContain('{{')
  })

  it.each([
    { responses: [0], reloads: 1, quits: 0 },
    { responses: [1], reloads: 0, quits: 1 }
  ])(
    'dispatches translated buttons by response index: $responses',
    async ({ responses, reloads, quits }) => {
      mainI18n.addResourceBundle('en', 'translation', {
        rendererRecovery: { reload: 'Recharger', quit: 'Quitter' }
      })
      const { run, shown, reload, quit } = harness({ responses })
      await run()
      expect(shown[0].buttons).toEqual(['Recharger', 'Quitter'])
      expect(reload).toHaveBeenCalledTimes(reloads)
      expect(quit).toHaveBeenCalledTimes(quits)
    }
  )

  it('offers reload and quit with the generic cause', async () => {
    const { run, shown, reload, quit } = harness({ responses: [0] })
    await run()
    expect(shown).toHaveLength(1)
    expect(shown[0].buttons).toEqual(['Reload', 'Quit'])
    // Escape lands on cancelId, and this box is window-modal over the window it is about: it must not quit.
    expect(shown[0].cancelId).toBe(0)
    expect(shown[0].detail).toContain('graphics-driver or installation problem')
    expect(reload).toHaveBeenCalledOnce()
    expect(quit).not.toHaveBeenCalled()
  })

  it('names the stalled reload instead of claiming a repeated crash', async () => {
    const { run, shown } = harness({ failure: 'reload-stalled', responses: [1] })
    await run()
    expect(shown[0].message).toContain('stopped responding while reloading')
    expect(shown[0].detail).toContain('never finished loading')
    expect(shown[0].detail).not.toContain('times in a row')
  })

  it('says Windows is out of memory with the commit left, instead of blaming drivers', async () => {
    const { run, shown, reload } = harness({
      failure: 'low-commit',
      availableCommitMB: 60,
      responses: [0]
    })
    await run()
    expect(shown[0].message).toBe('Windows is out of memory.')
    expect(shown[0].detail).toContain('only 60 MB of memory left')
    expect(shown[0].detail).toContain('increase the Windows page file size')
    expect(shown[0].detail).not.toContain('graphics')
    expect(shown[0].buttons).toEqual(['Reload', 'Quit'])
    expect(reload).toHaveBeenCalledOnce()
  })

  it('quits on the last button', async () => {
    const { run, reload, quit } = harness({ responses: [1] })
    await run()
    expect(quit).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
  })

  it('shows nothing once the app is already quitting', async () => {
    const { run, shown } = harness({ isQuitting: () => true })
    await run()
    expect(shown).toEqual([])
  })

  describe('after a renderer launch failure', () => {
    it('names the process limit when the probe is refused with EAGAIN', async () => {
      const probeLaunchCapacity = vi.fn(async () => 'EAGAIN')
      const { run, shown, reload, quit } = harness({
        failure: 'launch-failed',
        recentRecoveryCount: 8,
        probeLaunchCapacity
      })
      await run()
      expect(probeLaunchCapacity).toHaveBeenCalledOnce()
      // No Restart: app.relaunch needs a free process slot too and silently fails without one.
      expect(shown[0].buttons).toEqual(['Try Again', 'Quit'])
      expect(shown[0].defaultId).toBe(0)
      expect(shown[0].cancelId).toBe(0)
      expect(shown[0].message).toContain("couldn't start the process")
      expect(shown[0].detail).toContain('retried 8 times')
      expect(shown[0].detail).toContain('process limit')
      expect(shown[0].detail).not.toMatch(/graphics|driver/i)
      expect(reload).toHaveBeenCalledOnce()
      expect(quit).not.toHaveBeenCalled()
    })

    it('drops the graphics-driver blame when the probe could spawn', async () => {
      const { run, shown, quit } = harness({
        failure: 'launch-failed',
        probeLaunchCapacity: async () => 'ok',
        responses: [1]
      })
      await run()
      expect(shown[0].detail).not.toContain('process limit')
      expect(shown[0].detail).not.toMatch(/graphics|driver/i)
      expect(shown[0].detail).toContain('Try Again')
      expect(quit).toHaveBeenCalledOnce()
    })

    it('shows nothing when the app starts quitting during the probe', async () => {
      let quitting = false
      const { run, shown, reload } = harness({
        failure: 'launch-failed',
        isQuitting: () => quitting,
        probeLaunchCapacity: async () => {
          quitting = true
          return 'EAGAIN'
        }
      })
      await run()
      expect(shown).toEqual([])
      expect(reload).not.toHaveBeenCalled()
    })

    it('does not probe once the app is already quitting', async () => {
      const probeLaunchCapacity = vi.fn(async () => 'ok')
      const { run } = harness({
        failure: 'launch-failed',
        isQuitting: () => true,
        probeLaunchCapacity
      })
      await run()
      expect(probeLaunchCapacity).not.toHaveBeenCalled()
    })
  })
})
