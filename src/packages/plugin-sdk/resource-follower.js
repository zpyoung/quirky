import { applyResourceFrame, resourceViewState } from './live-resources.js'

/** A paired desktop gives up on a command after 15 seconds. */
const WAIT_MS = 12_000
const RETRY_DELAYS_MS = [0, 1000, 2000, 5000, 10_000]
/** The host drops the answer to a running call when it gives the panel a new session. */
const LOST_ANSWER_MS = 30_000
/** These can pass while a held view may still be shown. */
const PASSING_REASONS = ['not_enabled', 'provider_failed', 'too_many_subscriptions']
const IS_GONE = ['missing', 'replaced', 'revoked']

const fields = (value) => (typeof value === 'object' && value !== null ? value : {})

export async function followResource({ liveResources }, input) {
  const { projectKey, resource, since } = input
  let { subscription } = input
  if (subscription === undefined) {
    const opened = await liveResources.subscribe({
      projectKey,
      resource,
      ...(since === undefined ? {} : { since })
    })
    if (opened.status !== 'subscribed') {
      return opened
    }
    subscription = opened.subscription
  }
  try {
    const answer = await liveResources.next({ projectKey, subscription, waitMs: WAIT_MS })
    return { ...answer, subscription, at: Date.now() }
  } catch (error) {
    // The panel never learns this ID, or starts over without it.
    await liveResources.release({ projectKey, subscription }).catch(() => {})
    throw error
  }
}

export class ResourceFollower {
  #followed
  #port
  #onState
  #view = null
  #checkedAt = null
  #subscription = null
  /** Tells the running loop from one that was paused while it waited. */
  #turn = null
  #failures = 0
  #endWait = () => {}
  #expiryTimer
  #isClosed = false

  constructor(followed, port, onState) {
    this.#followed = followed
    this.#port = port
    this.#onState = onState
  }

  start() {
    if (this.#isClosed) {
      return
    }
    this.pause()
    const turn = Symbol('turn')
    this.#turn = turn
    this.#failures = 0
    this.#report(this.#view ? 'reconnecting' : 'loading')
    void this.#follow(turn)
  }

  pause() {
    this.#turn = null
    this.#endWait()
    this.#release()
  }

  close() {
    this.#isClosed = true
    this.pause()
    this.#drop()
  }

  async #follow(turn) {
    while (turn === this.#turn) {
      try {
        const answer = await Promise.race([this.#ask(turn), this.#wait(LOST_ANSWER_MS)])
        if (turn === this.#turn) {
          this.#endWait()
          this.#accept(fields(answer))
        }
      } catch (error) {
        if (turn === this.#turn) {
          this.#endWait()
          if (String(error).includes('scope_denied')) {
            this.#end('unavailable', 'revoked')
          } else {
            this.#retry()
          }
        }
      }
      if (turn === this.#turn && this.#failures > 0) {
        await this.#wait(RETRY_DELAYS_MS[Math.min(this.#failures, RETRY_DELAYS_MS.length) - 1])
      }
    }
  }

  async #ask(turn) {
    const subscription = this.#subscription
    const answer = fields(await this.#port.follow(this.#request()))
    if (turn !== this.#turn && !subscription) {
      // It was paused before it knew this ID.
      this.#unfollow(answer.subscription)
    }
    return answer
  }

  #wait(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      this.#endWait = () => {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  #request() {
    const { projectKey, resource } = this.#followed
    const subscription = this.#subscription
    return {
      projectKey,
      resource,
      ...(subscription ? { subscription } : this.#view ? { since: this.#view.cursor } : {})
    }
  }

  #accept(answer) {
    if (typeof answer.subscription === 'string') {
      this.#subscription = answer.subscription
    }
    const at = typeof answer.at === 'number' ? answer.at : Date.now()
    switch (answer.status) {
      case 'frame':
        this.#apply(answer.frame, at)
        break
      case 'waiting':
        this.#confirm(at)
        break
      case 'unavailable':
        this.#refuse(String(answer.reason))
        break
      default:
        this.#retry()
    }
  }

  #apply(frame, at) {
    const { projectKey, resource, schemas } = this.#followed
    const next = applyResourceFrame(this.#view, frame, {
      resource: { ...resource, projectKey },
      schemas
    })
    if (next.status === 'updated') {
      this.#view = next.view
      clearTimeout(this.#expiryTimer)
      this.#expiryTimer = setTimeout(() => this.#expire(), next.view.expiresAt - at)
      this.#confirm(at)
      return
    }
    const { reason } = next
    if (reason !== 'gap') {
      this.#drop()
    }
    if (IS_GONE.includes(reason)) {
      this.#end('unavailable', reason)
    } else if (reason.startsWith('unsupported')) {
      this.#end('fallback', reason)
    } else {
      this.#retry()
    }
  }

  /** The host checked access again for this answer, even when it brought nothing new. */
  #confirm(at) {
    this.#failures = 0
    const view = this.#view
    if (!view) {
      return
    }
    this.#checkedAt = Date.now()
    const isCurrent = view.health.state === 'healthy' && resourceViewState(view, at) === 'current'
    this.#report(isCurrent ? 'live' : 'stale', view.health.reason)
  }

  #refuse(reason) {
    if (this.#view && PASSING_REASONS.includes(reason)) {
      this.#retry()
    } else {
      this.#end(IS_GONE.includes(reason) ? 'unavailable' : 'fallback', reason)
    }
  }

  /** Subscribes again from the held revision, because an answer may have been lost on the way. */
  #retry() {
    this.#failures += 1
    this.#release()
    this.#report('reconnecting')
  }

  #end(phase, reason) {
    this.pause()
    this.#drop()
    this.#report(phase, reason)
  }

  #expire() {
    this.#drop()
    this.#report('reconnecting')
  }

  #drop() {
    clearTimeout(this.#expiryTimer)
    this.#view = null
    this.#checkedAt = null
  }

  #release() {
    this.#unfollow(this.#subscription)
    this.#subscription = null
  }

  /** If the host never hears of it, the lease ends the subscription after a minute. */
  #unfollow(subscription) {
    if (typeof subscription === 'string') {
      const { projectKey } = this.#followed
      this.#port.unfollow({ projectKey, subscription }).catch(() => {})
    }
  }

  #report(phase, reason = null) {
    if (!this.#isClosed) {
      this.#onState({ phase, reason, view: this.#view, checkedAt: this.#checkedAt })
    }
  }
}
