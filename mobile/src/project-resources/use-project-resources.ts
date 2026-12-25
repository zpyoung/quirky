import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppActive } from '../hooks/use-now'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  readSummaries,
  type ResourceSummaries,
  type ResourcesHost
} from './project-resources-reads'

const TYPING_MS = 250

/**
 * `hidden` is also what an older host or a project without this plugin gets, so nothing changes for
 * them. `unknown` keeps nothing on screen, because a revoked project can't be told apart from an
 * unreachable one. `revoked` comes only after this phone could read them.
 */
type View =
  | { phase: 'hidden' | 'unknown' | 'rereading' | 'failed' | 'revoked' }
  | { phase: 'ready'; page: ResourceSummaries; reading: boolean; pageFailed: boolean }

type Read = { client: RpcClient | null; workspace: string; view: View; wasRead: boolean }

/** What the project holds, read again after each reconnect, return to the app or refresh. */
export function useProjectResources({
  client,
  connState,
  workspace
}: {
  client: RpcClient | null
  connState: ConnectionState
  workspace: string
}) {
  const isActive = useAppActive()
  const connected = client !== null && connState === 'connected'
  const [query, setQuery] = useState('')
  const [reads, setReads] = useState(0)
  const [last, setLast] = useState<Read>({
    client,
    workspace,
    view: { phase: 'hidden' },
    wasRead: false
  })
  const turn = useRef(0)
  // Another host or workspace never shows, for even one frame, what the last one answered.
  const isSame = last.client === client && last.workspace === workspace
  const view: View = !connected ? { phase: 'unknown' } : isSame ? last.view : { phase: 'hidden' }

  const show = useCallback(
    (next: (before: Read) => View) =>
      setLast((held) => {
        const before: Read =
          held.client === client && held.workspace === workspace
            ? held
            : { client, workspace, view: { phase: 'hidden' }, wasRead: false }
        const after = next(before)
        return { ...before, view: after, wasRead: before.wasRead || after.phase === 'ready' }
      }),
    [client, workspace]
  )

  const revoke = useCallback(
    () => show(({ wasRead }) => ({ phase: wasRead ? 'revoked' : 'hidden' })),
    [show]
  )

  const refresh = useCallback(() => setReads((count) => count + 1), [])

  useEffect(() => {
    const mine = ++turn.current
    const stop = () => {
      turn.current++
    }
    if (!connected) {
      show(() => ({ phase: 'unknown' }))
      return stop
    }
    if (!isActive) {
      return stop
    }
    const host: ResourcesHost = { client, workspace }
    show(({ view: held, wasRead }) =>
      held.phase === 'ready'
        ? { ...held, reading: true }
        : { phase: wasRead ? 'rereading' : 'hidden' }
    )
    const timer = setTimeout(
      () => {
        void readSummaries(host, query.trim(), null).then((answer) => {
          if (mine !== turn.current) {
            return
          }
          if (answer.state === 'read') {
            show(() => ({ phase: 'ready', page: answer.value, reading: false, pageFailed: false }))
          } else if (answer.state === 'absent') {
            revoke()
          } else {
            show(() => ({ phase: 'failed' }))
          }
        })
      },
      query ? TYPING_MS : 0
    )
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [client, connected, isActive, query, reads, revoke, show, workspace])

  const cursor = view.phase === 'ready' && !view.reading ? view.page.nextCursor : null

  /** Keeps what is shown when the next page can't be read. */
  async function more(): Promise<void> {
    if (!client || !cursor) {
      return
    }
    const mine = ++turn.current
    show(({ view: held }) =>
      held.phase === 'ready' ? { ...held, reading: true, pageFailed: false } : held
    )
    const answer = await readSummaries({ client, workspace }, query.trim(), cursor)
    if (mine !== turn.current) {
      return
    }
    if (answer.state === 'absent') {
      revoke()
    } else if (answer.state === 'moved') {
      refresh()
    } else {
      show(({ view: held }) => {
        if (held.phase !== 'ready') {
          return held
        }
        if (answer.state !== 'read') {
          return { ...held, reading: false, pageFailed: true }
        }
        const known = new Set(held.page.items.map(({ id }) => id))
        const added = answer.value.items.filter(({ id }) => !known.has(id))
        const page = {
          ...answer.value,
          note: held.page.note,
          items: [...held.page.items, ...added]
        }
        return { phase: 'ready', page, reading: false, pageFailed: false }
      })
    }
  }

  return { view, query, setQuery, refresh, more, revoke }
}
