import { useEffect, useRef, useState } from 'react'
import { useAppActive } from '../hooks/use-now'
import { openExternalLink } from '../platform/external-link'
import { readDetail, type ResourceDetail, type ResourcesHost } from './project-resources-reads'

type View =
  | { phase: 'reading' | 'failed' | 'gone' }
  | { phase: 'ready'; detail: ResourceDetail; reading: boolean; failed: boolean }

/** One resource. Everything about it is read again before its address is opened. */
export function useResourceDetail(
  { client, workspace }: ResourcesHost,
  id: string,
  onRevoked: () => void
) {
  const isActive = useAppActive()
  const [view, setView] = useState<View>({ phase: 'reading' })
  const [reads, setReads] = useState(0)
  const turn = useRef(0)
  const revoked = useRef(onRevoked)
  revoked.current = onRevoked

  useEffect(() => {
    const mine = ++turn.current
    const stop = () => {
      turn.current++
    }
    if (isActive) {
      void readDetail({ client, workspace }, id, null).then((answer) => {
        if (mine !== turn.current) {
          return
        }
        if (answer.state === 'read') {
          setView({ phase: 'ready', detail: answer.value, reading: false, failed: false })
        } else if (answer.state === 'absent') {
          revoked.current()
        } else {
          setView({ phase: answer.state === 'gone' ? 'gone' : 'failed' })
        }
      })
    }
    return stop
  }, [client, id, isActive, reads, workspace])

  async function readAgain(
    cursor: string | null,
    merged: (answer: ResourceDetail, before: ResourceDetail) => ResourceDetail
  ): Promise<ResourceDetail | null> {
    if (view.phase !== 'ready' || view.reading) {
      return null
    }
    const before = view.detail
    const mine = ++turn.current
    setView({ ...view, reading: true, failed: false })
    const answer = await readDetail({ client, workspace }, id, cursor)
    if (mine !== turn.current) {
      return null
    }
    if (answer.state === 'read') {
      setView({
        phase: 'ready',
        detail: merged(answer.value, before),
        reading: false,
        failed: false
      })
      return answer.value
    }
    if (answer.state === 'absent') {
      revoked.current()
    } else if (answer.state === 'moved') {
      setReads(reads + 1)
    } else {
      setView(
        answer.state === 'gone'
          ? { phase: 'gone' }
          : { phase: 'ready', detail: before, reading: false, failed: true }
      )
    }
    return null
  }

  return {
    view,
    retry: () => {
      setView({ phase: 'reading' })
      setReads(reads + 1)
    },
    moreUses: () =>
      view.phase === 'ready' && view.detail.nextCursor
        ? readAgain(view.detail.nextCursor, (page, before) => ({
            ...page,
            uses: [...before.uses, ...page.uses]
          }))
        : null,
    /** It could have been removed or taken from this phone since it was shown. */
    open: async () => {
      const detail = await readAgain(null, (fresh) => fresh)
      if (detail?.url) {
        openExternalLink(detail.url)
      }
    }
  }
}
