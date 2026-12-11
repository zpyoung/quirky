import { describe, expect, it, vi } from 'vitest'
import { HostAccountSignIn } from './host-account-sign-in'

const claudePrompt = {
  provider: 'claude',
  url: 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback'
} as const

describe('paired account sign-in', () => {
  it('only lets the starting device see and answer the challenge', async () => {
    const flows = new HostAccountSignIn(async (_, channel) => {
      channel.onPrompt(claudePrompt)
      const code = await channel.nextCode
      if (code !== 'accepted') {
        throw new Error('Provider output can contain the submitted code')
      }
      return { phase: 'signed-in', claude: { accounts: [], activeAccountId: null } }
    })
    expect(flows.start('desktop-a', 'flow', 'claude')).toEqual({
      phase: 'waiting',
      prompt: claudePrompt
    })
    expect(() => flows.status('desktop-b', 'flow')).toThrow('no longer active')
    expect(() => flows.submit('desktop-b', 'flow', 'accepted')).toThrow('no longer active')
    expect(() => flows.cancel('desktop-b', 'flow')).toThrow('no longer active')
    expect(flows.start('desktop-a', 'flow', 'claude')).toEqual({
      phase: 'waiting',
      prompt: claudePrompt
    })
    flows.submit('desktop-a', 'flow', 'accepted')
    await vi.waitFor(() =>
      expect(flows.status('desktop-a', 'flow')).toMatchObject({ phase: 'signed-in' })
    )
    expect(flows.status('desktop-a', 'flow')).not.toHaveProperty('prompt')
  })

  it('clears the challenge immediately when the owning device cancels', async () => {
    const flows = new HostAccountSignIn(async (_, channel) => {
      channel.onPrompt(claudePrompt)
      const finished = Promise.withResolvers<never>()
      channel.signal.addEventListener('abort', () => finished.reject(new Error('stopped')), {
        once: true
      })
      return finished.promise
    })
    flows.start('desktop', 'flow', 'claude')
    const cancelling = flows.cancel('desktop', 'flow')
    expect(cancelling).toEqual({ phase: 'finishing' })
    await vi.waitFor(() => expect(flows.status('desktop', 'flow')).toEqual({ phase: 'cancelled' }))
  })

  it('does not renew the owner lock on polls or idempotent starts', async () => {
    vi.useFakeTimers()
    try {
      const flows = new HostAccountSignIn(async (_, channel) => {
        channel.onPrompt(claudePrompt)
        const finished = Promise.withResolvers<never>()
        channel.signal.addEventListener('abort', () => finished.reject(new Error('stopped')), {
          once: true
        })
        return finished.promise
      })
      flows.start('desktop-a', 'old', 'claude')
      await vi.advanceTimersByTimeAsync(45_000)
      expect(flows.status('desktop-a', 'old').phase).toBe('waiting')
      await vi.advanceTimersByTimeAsync(44_999)
      expect(flows.start('desktop-a', 'old', 'claude').phase).toBe('waiting')
      expect(() => flows.start('desktop-b', 'new', 'claude')).toThrow('already running')
      await vi.advanceTimersByTimeAsync(1)

      expect(flows.status('desktop-a', 'old')).toEqual({ phase: 'cancelled' })
      expect(flows.start('desktop-b', 'new', 'claude').phase).toBe('waiting')
      flows.cancel('desktop-b', 'new')
      await vi.advanceTimersByTimeAsync(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('publishes a failure without the provider output or challenge', async () => {
    const flows = new HostAccountSignIn(async (_, channel) => {
      channel.onPrompt(claudePrompt)
      throw new Error(await channel.nextCode)
    })
    flows.start('desktop', 'flow', 'claude')
    flows.submit('desktop', 'flow', 'private-provider-diagnostic')
    await vi.waitFor(() => expect(flows.status('desktop', 'flow')).toEqual({ phase: 'failed' }))
  })

  it('will not show a Claude challenge redirecting to another site', async () => {
    const flows = new HostAccountSignIn(async (_, channel) => {
      channel.onPrompt({
        provider: 'claude',
        url: 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fexample.test'
      })
      throw new Error('No sign-in link')
    })
    expect(flows.start('desktop', 'flow', 'claude')).toEqual({ phase: 'starting' })
    await vi.waitFor(() => expect(flows.status('desktop', 'flow')).toEqual({ phase: 'failed' }))
  })
})
