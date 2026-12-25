import { useCallback, useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored, subscribeMirroredKey } from '../storage/mirrored-storage-keys'

const KEY = 'quirky:autoCardLayout'
const ON = 'true'

/** Whether this phone fits its cards to the screen. Kept on the phone: a host never reads or writes it. */
export function useAutoCardLayoutChoice(): {
  autoCardLayout: boolean
  saveAutoCardLayout: (on: boolean) => Promise<void>
} {
  const [autoCardLayout, setAutoCardLayout] = useState(false)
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
  const saveAutoCardLayout = useCallback((on: boolean) => persistMirrored(KEY, on ? ON : null), [])
  return { autoCardLayout, saveAutoCardLayout }
}
