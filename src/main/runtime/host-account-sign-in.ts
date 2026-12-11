import {
  isHostAccountSignInPage,
  type HostAccountSignInChannel,
  type HostAccountSignInProvider,
  type HostAccountSignInState
} from '../../shared/host-account-sign-in'

const OWNER_SILENCE_MS = 90_000
const MAX_SIGN_IN_MS = 10 * 60_000
const FINISHED_RETENTION_MS = 60_000

type Flow = {
  owner: string
  id: string
  provider: HostAccountSignInProvider
  state: HostAccountSignInState
  stop: AbortController
  expiresAt: number
  sendCode: ((code: string) => void) | null
  timer?: ReturnType<typeof setTimeout>
}

type SignInRunner = (
  provider: HostAccountSignInProvider,
  channel: HostAccountSignInChannel
) => Promise<Extract<HostAccountSignInState, { phase: 'signed-in' }>>

export class HostAccountSignIn {
  private active: Flow | null = null
  private readonly latest = new Map<string, Flow>()

  constructor(private readonly run: SignInRunner) {}

  start(owner: string, id: string, provider: HostAccountSignInProvider): HostAccountSignInState {
    const existing = this.latest.get(owner)
    if (existing?.id === id && existing.provider === provider) {
      this.touch(existing)
      return existing.state
    }
    if (this.active) {
      throw new Error('Finish or cancel the account sign-in already running on this host.')
    }
    clearTimeout(existing?.timer)
    const code = Promise.withResolvers<string>()
    const flow: Flow = {
      owner,
      id,
      provider,
      state: { phase: 'starting' },
      stop: new AbortController(),
      expiresAt: Date.now() + MAX_SIGN_IN_MS,
      sendCode: code.resolve
    }
    void code.promise.catch(() => {})
    this.active = flow
    this.latest.set(owner, flow)
    this.touch(flow)
    void this.signIn(flow, code)
    return flow.state
  }

  status(owner: string, id: string): HostAccountSignInState {
    const flow = this.requireFlow(owner, id)
    this.touch(flow)
    return flow.state
  }

  submit(owner: string, id: string, code: string): HostAccountSignInState {
    const flow = this.requireFlow(owner, id)
    if (
      flow.state.phase !== 'waiting' ||
      flow.state.prompt.provider !== 'claude' ||
      flow.stop.signal.aborted
    ) {
      throw new Error('This sign-in is not waiting for a code.')
    }
    flow.state = { phase: 'finishing' }
    this.touch(flow)
    flow.sendCode?.(code)
    return flow.state
  }

  cancel(owner: string, id: string): HostAccountSignInState {
    const flow = this.requireFlow(owner, id)
    if (this.active === flow) {
      flow.state = { phase: 'finishing' }
      flow.stop.abort()
    }
    return flow.state
  }

  private requireFlow(owner: string, id: string): Flow {
    const flow = this.latest.get(owner)
    if (flow?.id !== id) {
      throw new Error('This sign-in is no longer active for this device.')
    }
    return flow
  }

  private touch(flow: Flow): void {
    if (this.active === flow && !flow.stop.signal.aborted) {
      clearTimeout(flow.timer)
      const delay = Math.min(OWNER_SILENCE_MS, flow.expiresAt - Date.now())
      flow.timer = setTimeout(() => this.cancel(flow.owner, flow.id), delay)
      flow.timer.unref()
    }
  }

  private async signIn(flow: Flow, code: PromiseWithResolvers<string>): Promise<void> {
    try {
      flow.state = await this.run(flow.provider, {
        signal: flow.stop.signal,
        nextCode: code.promise,
        onPrompt: (prompt) => {
          if (
            flow.state.phase === 'starting' &&
            !flow.stop.signal.aborted &&
            prompt.provider === flow.provider &&
            isHostAccountSignInPage(prompt.provider, prompt.url)
          ) {
            flow.state = { phase: 'waiting', prompt }
          }
        }
      })
    } catch {
      // CLI output may contain OAuth data; only the owning device's challenge is publishable.
      flow.state = { phase: flow.stop.signal.aborted ? 'cancelled' : 'failed' }
    } finally {
      this.active = null
      flow.sendCode = null
      code.reject(new Error('Sign-in ended.'))
      clearTimeout(flow.timer)
      flow.timer = setTimeout(() => this.latest.delete(flow.owner), FINISHED_RETENTION_MS)
      flow.timer.unref()
    }
  }
}
