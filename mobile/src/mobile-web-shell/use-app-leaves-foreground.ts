import { useEffect, useLayoutEffect, useRef } from 'react'
import { AppState } from 'react-native'

export function useAppLeavesForeground(onLeave: () => void): void {
  const latest = useRef(onLeave)
  useLayoutEffect(() => {
    latest.current = onLeave
  }, [onLeave])
  useEffect(() => {
    let away = AppState.currentState !== 'active'
    const leave = () => {
      if (!away) {
        away = true
        latest.current()
      }
    }
    const returnToApp = () => {
      away = false
    }
    const change = AppState.addEventListener('change', (state) =>
      state === 'active' ? returnToApp() : leave()
    )
    const blur = AppState.addEventListener('blur', leave)
    const focus = AppState.addEventListener('focus', returnToApp)
    return () => {
      change.remove()
      blur.remove()
      focus.remove()
    }
  }, [])
}
