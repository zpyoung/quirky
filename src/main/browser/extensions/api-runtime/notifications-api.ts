import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { extensionNotificationDesktop } from './notification-desktop'
import type { WorkerEvent } from './worker-events'

const id = z.string().max(500)
const options = z
  .object({
    type: z.enum(['basic', 'image', 'list', 'progress']),
    title: z.string(),
    message: z.string(),
    contextMessage: z.string(),
    iconUrl: z.string(),
    buttons: z.array(z.object({ title: z.string() })),
    silent: z.boolean(),
    requireInteraction: z.boolean(),
    priority: z.number().int()
  })
  .partial()
const invocation = z.discriminatedUnion('method', [
  z.strictObject({
    method: z.literal('notifications.create'),
    args: z.union([z.tuple([options]), z.tuple([id.nullable(), options])])
  }),
  z.strictObject({ method: z.literal('notifications.update'), args: z.tuple([id, options]) }),
  z.strictObject({ method: z.literal('notifications.clear'), args: z.tuple([id]) }),
  z.strictObject({ method: z.literal('notifications.getAll'), args: z.tuple([]) }),
  z.strictObject({ method: z.literal('notifications.getPermissionLevel'), args: z.tuple([]) })
])

type Options = z.infer<typeof options>
type Entry = { options: Options; close?: () => void }
type Reply = { ok: true; value: unknown } | { ok: false; error: string }
const MAX_ACTIVE = 100
const MAX_DISPLAY_PER_MINUTE = 8
const DISPLAY_WINDOW_MS = 60_000

export class ExtensionNotifications {
  private readonly shown = new Map<string, Entry>()
  private readonly displayTimes: number[] = []
  private unwatch?: () => void

  constructor(
    private readonly owner: { id: string; path: string },
    private readonly current: () => boolean,
    private readonly emit: (event: WorkerEvent, args: unknown[]) => void
  ) {}

  async invoke(raw: unknown, extensionName: string): Promise<Reply> {
    const call = invocation.safeParse(raw)
    if (!call.success) {
      return { ok: false, error: 'Unsupported notifications method or invalid arguments' }
    }
    const { method, args } = call.data
    switch (method) {
      case 'notifications.getPermissionLevel':
        return { ok: true, value: await extensionNotificationDesktop.permission() }
      case 'notifications.getAll':
        return {
          ok: true,
          value: Object.fromEntries([...this.shown.keys()].map((key) => [key, true]))
        }
      case 'notifications.clear': {
        const cleared = this.retire(args[0])
        if (cleared) {
          this.emit('notifications.onClosed', [args[0], false])
        }
        return { ok: true, value: cleared }
      }
      case 'notifications.create': {
        const [key, details] = args.length === 2 ? args : ([null, args[0]] as const)
        if (!details.type || details.title === undefined || details.message === undefined) {
          return {
            ok: false,
            error: 'Some of the required properties are missing: type, title and message.'
          }
        }
        const notificationId = key || randomUUID()
        if ((await extensionNotificationDesktop.permission()) !== 'granted' || !this.current()) {
          return { ok: false, error: 'Desktop notifications are not authorized' }
        }
        if (this.shown.size >= MAX_ACTIVE && !this.shown.has(notificationId)) {
          return { ok: false, error: 'Too many active notifications' }
        }
        return (await this.replace(notificationId, details, extensionName))
          ? { ok: true, value: notificationId }
          : { ok: false, error: 'Could not show notification' }
      }
      case 'notifications.update': {
        const [key, details] = args
        const entry = this.shown.get(key)
        if (!entry) {
          return { ok: true, value: false }
        }
        if ((await extensionNotificationDesktop.permission()) !== 'granted' || !this.current()) {
          return { ok: false, error: 'Desktop notifications are not authorized' }
        }
        if (this.shown.get(key) !== entry) {
          return { ok: true, value: false }
        }
        return {
          ok: true,
          value: await this.replace(key, { ...entry.options, ...details }, extensionName)
        }
      }
    }
  }

  watchPermission(watch: boolean): void {
    if (watch) {
      this.unwatch ??= extensionNotificationDesktop.watchPermission((level) => {
        if (this.current()) {
          this.emit('notifications.onPermissionLevelChanged', [level])
        }
      })
    } else {
      this.unwatch?.()
      this.unwatch = undefined
    }
  }

  close(): void {
    this.watchPermission(false)
    for (const key of this.shown.keys()) {
      this.retire(key)
    }
  }

  private retire(key: string, closeNative = true): boolean {
    const entry = this.shown.get(key)
    if (!entry) {
      return false
    }
    this.shown.delete(key)
    if (closeNative) {
      entry.close?.()
    }
    return true
  }

  private async replace(key: string, options: Options, extensionName: string): Promise<boolean> {
    const now = performance.now()
    while (this.displayTimes.length && this.displayTimes[0] <= now - DISPLAY_WINDOW_MS) {
      this.displayTimes.shift()
    }
    if (this.displayTimes.length >= MAX_DISPLAY_PER_MINUTE) {
      return false
    }
    this.displayTimes.push(now)
    this.retire(key)
    const entry: Entry = { options }
    this.shown.set(key, entry)
    const owns = () => this.shown.get(key) === entry
    const current = () => owns() && this.current()
    try {
      const close = await extensionNotificationDesktop.show(
        { ...this.owner, name: extensionName },
        options,
        current,
        (event) => {
          if (!current()) {
            return
          }
          switch (event.kind) {
            case 'clicked':
              this.retire(key, false)
              this.emit('notifications.onClicked', [key])
              break
            case 'action':
              this.emit('notifications.onButtonClicked', [key, event.index])
              break
            case 'closed':
              this.retire(key, false)
              this.emit('notifications.onClosed', [key, event.byUser])
              break
            case 'failed':
              this.retire(key, false)
              break
          }
        }
      )
      if (close && current()) {
        entry.close = close
        return true
      }
      close?.()
      return false
    } finally {
      if (!entry.close && owns()) {
        this.shown.delete(key)
      }
    }
  }
}
