import { useCallback, useEffect, useState } from 'react'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { getFindRequestQuery } from '@/lib/find-query-bounds'
import { FindInPageBar } from '@/components/find-in-page-bar'

type PdfFindProps = {
  isOpen: boolean
  onClose: () => void
  eventBusRef: React.RefObject<InstanceType<typeof EventBus> | null>
}

export default function PdfFind({
  isOpen,
  onClose,
  eventBusRef
}: PdfFindProps): React.JSX.Element | null {
  const [query, setQuery] = useState('')
  const [activeMatch, setActiveMatch] = useState(0)
  const [totalMatches, setTotalMatches] = useState(0)
  const requestQuery = getFindRequestQuery(query)

  const dispatchFind = useCallback(
    (type: string, findPrevious = false): void => {
      const eventBus = eventBusRef.current
      if (!eventBus || !requestQuery) {
        return
      }
      eventBus.dispatch('find', {
        source: null,
        type,
        query: requestQuery,
        highlightAll: true,
        caseSensitive: false,
        entireWord: false,
        findPrevious
      })
    },
    [eventBusRef, requestQuery]
  )

  const findNext = useCallback(() => {
    if (requestQuery) {
      dispatchFind('again', false)
    }
  }, [requestQuery, dispatchFind])

  const findPrevious = useCallback(() => {
    if (requestQuery) {
      dispatchFind('again', true)
    }
  }, [requestQuery, dispatchFind])

  const handleInputRef = useCallback((input: HTMLInputElement | null) => {
    if (!input) {
      return
    }
    input.focus()
    input.select()
  }, [])

  // Subscribe before dispatching: PDF.js can report cached counts synchronously.
  useEffect(() => {
    const eventBus = eventBusRef.current
    if (!eventBus || !isOpen) {
      return
    }
    const handleMatchesCount = (evt: {
      matchesCount: { current: number; total: number }
    }): void => {
      setActiveMatch(evt.matchesCount.current)
      setTotalMatches(evt.matchesCount.total)
    }
    eventBus.on('updatefindmatchescount', handleMatchesCount)
    // Navigation and zero-result searches report counts on the control-state event.
    eventBus.on('updatefindcontrolstate', handleMatchesCount)
    return () => {
      eventBus.off('updatefindmatchescount', handleMatchesCount)
      eventBus.off('updatefindcontrolstate', handleMatchesCount)
    }
  }, [eventBusRef, isOpen])

  useEffect(() => {
    if (!isOpen) {
      return
    }
    if (!requestQuery) {
      const eventBus = eventBusRef.current
      if (eventBus) {
        eventBus.dispatch('findbarclose', { source: null })
      }
      return
    }
    dispatchFind('')
  }, [requestQuery, isOpen, dispatchFind, eventBusRef])

  // Why: close hides the bar immediately; reset counters before the next commit
  // so reopening with the same query never paints stale match totals.
  if ((!isOpen || !requestQuery) && (activeMatch !== 0 || totalMatches !== 0)) {
    setActiveMatch(0)
    setTotalMatches(0)
  }

  if (!isOpen) {
    return null
  }

  return (
    <FindInPageBar
      inputRef={handleInputRef}
      query={query}
      onQueryChange={setQuery}
      matches={{ active: activeMatch, total: totalMatches }}
      onFindPrevious={findPrevious}
      onFindNext={findNext}
      onClose={onClose}
    />
  )
}
