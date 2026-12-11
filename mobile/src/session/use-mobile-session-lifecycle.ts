import { useEffect, useRef, useCallback } from 'react'
import { AppState, type AppStateStatus, Platform } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { loadHosts } from '../transport/host-store'
import { loadTerminalAccessoryLayout } from '../terminal/terminal-accessory-layout'
import {
  recoverActiveTerminalAfterForeground,
  shouldRecoverTerminalOnAppStateChange
} from '../terminal/terminal-foreground-recovery'
import { loadCustomKeys, subscribeStoredCustomKeys } from '../terminal/terminal-custom-keys'
import type { MobileSessionTabReconciliationModel } from './use-mobile-session-tab-reconciliation'

export function useMobileSessionLifecycle(scope: MobileSessionTabReconciliationModel) {
  const {
    hostId,
    connState,
    customKeys,
    setCustomKeys,
    setVisibleBuiltInIds,
    setHostEndpoint,
    connStateRef,
    terminalRefs,
    terminalResumeRef,
    initializedHandlesRef,
    activeHandleRef,
    scheduleDelayedAction,
    unsubscribeTerminal,
    subscribeToTerminal
  } = scope
  // Why: the shared client owns authenticated identity; this host read only supplies connection-hint metadata.
  useEffect(() => {
    if (!hostId) {
      return
    }
    let stale = false
    void loadHosts().then((hosts) => {
      if (stale) {
        return
      }
      const host = hosts.find((h) => h.id === hostId)
      if (host) {
        setHostEndpoint(host.endpoint)
      }
    })
    return () => {
      stale = true
    }
  }, [hostId])

  const customKeysRef = useRef(customKeys)
  useEffect(() => {
    customKeysRef.current = customKeys
  }, [customKeys])
  const customKeysReadRevisionRef = useRef(0)
  const refreshCustomKeys = useCallback(() => {
    const revision = ++customKeysReadRevisionRef.current
    const keysAtStart = customKeysRef.current
    void loadCustomKeys(keysAtStart).then((keys) => {
      if (customKeysReadRevisionRef.current === revision && customKeysRef.current === keysAtStart) {
        setCustomKeys(keys)
      }
    })
    return () => {
      if (customKeysReadRevisionRef.current === revision) {
        customKeysReadRevisionRef.current += 1
      }
    }
  }, [])

  useEffect(
    () =>
      subscribeStoredCustomKeys((keys) => {
        // An accepted write is at least as new as any read still in flight.
        customKeysReadRevisionRef.current += 1
        customKeysRef.current = keys
        setCustomKeys(keys)
      }),
    []
  )

  const layoutReadRevisionRef = useRef(0)
  const refreshAccessoryLayout = useCallback(() => {
    const revision = ++layoutReadRevisionRef.current
    void loadTerminalAccessoryLayout().then((layout) => {
      if (layoutReadRevisionRef.current === revision) {
        setVisibleBuiltInIds(layout.visibleBuiltInIds)
      }
    })
    return () => {
      if (layoutReadRevisionRef.current === revision) {
        layoutReadRevisionRef.current += 1
      }
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      const releaseKeys = refreshCustomKeys()
      const releaseLayout = refreshAccessoryLayout()
      return () => {
        releaseKeys()
        releaseLayout()
      }
    }, [refreshAccessoryLayout, refreshCustomKeys])
  )

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s: AppStateStatus) => {
      if (s === 'active') {
        refreshCustomKeys()
        refreshAccessoryLayout()
      }
    })
    return () => {
      customKeysReadRevisionRef.current += 1
      layoutReadRevisionRef.current += 1
      sub.remove()
    }
  }, [refreshAccessoryLayout, refreshCustomKeys])

  const pendingForegroundRecoveryRef = useRef(false)
  useEffect(() => {
    let previousAppState: AppStateStatus | null = AppState.currentState
    const sub = AppState.addEventListener('change', (nextAppState: AppStateStatus) => {
      const shouldRecover = shouldRecoverTerminalOnAppStateChange(
        previousAppState,
        nextAppState,
        Platform.OS
      )
      previousAppState = nextAppState
      if (!shouldRecover) {
        return
      }
      terminalResumeRef.current.clear()
      for (const terminalRef of terminalRefs.current.values()) {
        terminalRef.prepareForForegroundRecovery()
      }
      // Why: iOS can resume a WKWebView with a blank xterm store and no web-ready; invalidate the latch so init waits for the pong.
      const outcome = recoverActiveTerminalAfterForeground({
        activeHandleRef,
        terminalRefs,
        initializedHandlesRef,
        connStateRef,
        unsubscribeTerminal,
        subscribeToTerminal,
        schedule: scheduleDelayedAction
      })
      pendingForegroundRecoveryRef.current = outcome === 'deferred'
    })
    return () => {
      sub.remove()
    }
  }, [scheduleDelayedAction, subscribeToTerminal, terminalResumeRef, unsubscribeTerminal])

  // Why: resume lands mid-reconnect (socket dies in bg); re-run recovery once connected or a blanked WKWebView stays stale.
  useEffect(() => {
    if (connState !== 'connected' || !pendingForegroundRecoveryRef.current) {
      return
    }
    pendingForegroundRecoveryRef.current = false
    if (AppState.currentState !== 'active') {
      return
    }
    recoverActiveTerminalAfterForeground({
      activeHandleRef,
      terminalRefs,
      initializedHandlesRef,
      connStateRef,
      unsubscribeTerminal,
      subscribeToTerminal,
      schedule: scheduleDelayedAction
    })
  }, [connState, scheduleDelayedAction, subscribeToTerminal, unsubscribeTerminal])
  return {
    pendingForegroundRecoveryRef
  }
}

export type MobileSessionLifecycleModel = MobileSessionTabReconciliationModel &
  ReturnType<typeof useMobileSessionLifecycle>
