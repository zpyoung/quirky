import { useCallback, useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../storage/mirrored-storage-keys'

const KEY = 'quirky:autoCardLayout'
const ON = 'true'
const NOT_SAVED_NOTE = 'Couldn’t save the card layout on this phone.'

/** Whether this phone fits its cards to the screen. Kept on the phone: a host never reads or writes it. */
export function useAutoCardLayoutChoice(): {
  autoCardLayout: boolean
  /** Why the last choice did not stick, for the page it was made on. */
  cardLayoutError: string | null
  chooseAutoCardLayout: (on: boolean) => void
} {
  const [autoCardLayout, setAutoCardLayout] = useState(false)
  const [cardLayoutError, setCardLayoutError] = useState<string | null>(null)
  useEffect(() => {
    let stale = false
    let written = false
    const unsubscribe = subscribeMirroredKey(KEY, (raw) => {
      written = true
      setAutoCardLayout(raw === ON)
    })
    void AsyncStorage.getItem(KEY).then(
      (raw) => {
        if (!stale && !written) {
          setAutoCardLayout(raw === ON)
        }
      },
      () => {}
    )
    return () => {
      stale = true
      unsubscribe()
    }
  }, [])
  const chooseAutoCardLayout = useCallback(
    (on: boolean) => {
      setCardLayoutError(null)
      if (on !== autoCardLayout) {
        persistMirrored(KEY, on ? ON : null).catch(() => setCardLayoutError(NOT_SAVED_NOTE))
      }
    },
    [autoCardLayout]
  )
  return { autoCardLayout, cardLayoutError, chooseAutoCardLayout }
}
