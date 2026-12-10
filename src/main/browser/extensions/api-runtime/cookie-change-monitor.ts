import { cookieKey } from './cookies-api'
import type { StoredCookie, WorkerCookieStore } from './worker-cookie-store'

export type CookieChangeSource = Pick<Electron.Cookies, 'on' | 'off'>
export type OrdinaryCookieChange = {
  removed: boolean
  cookie: StoredCookie
  cause: 'explicit' | 'overwrite' | 'expired'
}

type Watch = {
  baseline?: Map<string, StoredCookie>
  loading: boolean
  dirty: boolean
  initial?: Promise<void>
  timer?: NodeJS.Timeout
}
const UPDATE_DELAY_MS = 30

function unchanged(before: StoredCookie, after: StoredCookie): boolean {
  return (
    before.value === after.value &&
    before.expires === after.expires &&
    before.secure === after.secure &&
    before.httpOnly === after.httpOnly &&
    before.session === after.session &&
    before.sameSite === after.sameSite
  )
}

export class CookieChangeMonitor {
  private watch: Watch | undefined

  constructor(
    private readonly source: CookieChangeSource,
    private readonly read: WorkerCookieStore,
    private readonly current: () => boolean,
    private readonly publish: (change: OrdinaryCookieChange) => void
  ) {}

  // Electron's native record erases the partition key. Use it only as an invalidation signal.
  private readonly invalidate = (): void => {
    const watch = this.watch
    if (watch) {
      watch.dirty = true
      this.schedule(watch)
    }
  }

  start(): Promise<void> {
    if (this.watch) {
      return this.watch.initial ?? Promise.resolve()
    }
    const watch: Watch = { loading: false, dirty: false }
    this.watch = watch
    this.source.on('changed', this.invalidate)
    const initial = this.refresh(watch)
    watch.initial = initial
    return initial
  }

  stop(): void {
    const watch = this.watch
    if (watch) {
      this.watch = undefined
      clearTimeout(watch.timer)
      this.source.off('changed', this.invalidate)
    }
  }

  private schedule(watch: Watch): void {
    if (this.watch !== watch || !watch.dirty || watch.loading || watch.timer) {
      return
    }
    watch.timer = setTimeout(() => {
      watch.timer = undefined
      void this.refresh(watch)
    }, UPDATE_DELAY_MS)
    watch.timer.unref()
  }

  private async refresh(watch: Watch): Promise<void> {
    const current = (): boolean => this.watch === watch && this.current()
    if (!current()) {
      return
    }
    watch.loading = true
    watch.dirty = false
    try {
      const rows = await this.read(current, (jar) => jar.read())
      if (!current()) {
        return
      }
      const after = new Map<string, StoredCookie>()
      for (const cookie of rows) {
        after.set(cookieKey(cookie), cookie)
      }
      const before = watch.baseline
      watch.baseline = after
      if (before) {
        this.dispatchDiff(before, after)
      }
    } catch {
      // A later invalidation can recover; never infer a removal from an unreadable jar.
    } finally {
      watch.loading = false
      this.schedule(watch)
    }
  }

  private dispatchDiff(before: Map<string, StoredCookie>, after: Map<string, StoredCookie>): void {
    let now: number | undefined
    for (const [key, cookie] of before) {
      const replacement = after.get(key)
      if (replacement && unchanged(cookie, replacement)) {
        continue
      }
      const expired =
        !replacement && !cookie.session && cookie.expires <= (now ??= Date.now() / 1000)
      this.publish({
        removed: true,
        cookie,
        cause: replacement ? 'overwrite' : expired ? 'expired' : 'explicit'
      })
    }
    for (const [key, cookie] of after) {
      const previous = before.get(key)
      if (!previous || !unchanged(cookie, previous)) {
        this.publish({ removed: false, cookie, cause: 'explicit' })
      }
    }
  }
}
