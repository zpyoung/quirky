import { Buffer } from 'node:buffer'
import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import * as lowlight from 'lowlight'
import * as zod from 'zod'
import {
  nativeStoreModule,
  partialNativeModule,
  silentNativeSubscription
} from './native-module-traps'
import { reactNativeScreenMembers, screenNativeSubstitutes } from './screen-native-substitutes'

/**
 * What a mounted operation gets for its native imports; anything unlisted is refused. `react`,
 * `zod`, `lowlight` and `@noble/hashes` are real (React must be the renderer's instance), and
 * `expo-crypto` routes through the pinned Web Crypto. Device inputs are inert: no listener fires
 * and `Platform.OS` is `ios`. The clipboard is a per-recording fixture that starts empty. Partial
 * and store rules are in `native-module-traps.ts`, view packages in `screen-native-substitutes.ts`,
 * declarable devices in `declared-device-state.ts`.
 */
/** The system pasteboard as a per-recording cell: empty at mount, readable after a write. */
function pasteboardNativeStore(): unknown {
  let text: string | null = null
  return partialNativeModule('expo-clipboard', {
    getStringAsync: () => Promise.resolve(text ?? ''),
    hasStringAsync: () => Promise.resolve(text !== null),
    hasImageAsync: () => Promise.resolve(false),
    setStringAsync: (value: string) => {
      text = value
      return Promise.resolve(true)
    }
  })
}

export function nativeMountingSubstitutes(): Map<string, unknown> {
  return new Map<string, unknown>([
    ['react', React],
    ['react/jsx-runtime', ReactJsxRuntime],
    ['zod', zod],
    // Real: a stand-in would fabricate the diff preview's highlight tokens.
    ['lowlight', lowlight],
    ['@noble/hashes/sha256', partialNativeModule('@noble/hashes/sha256', { sha256 })],
    ['@noble/hashes/utils', partialNativeModule('@noble/hashes/utils', { bytesToHex })],
    [
      'expo-crypto',
      partialNativeModule('expo-crypto', {
        getRandomBytes: (length: number) =>
          globalThis.crypto.getRandomValues(new Uint8Array(length)),
        // Hashed before it resolves, as the native module's synchronous digest is.
        CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
        digest: async (_algorithm: string, data: Uint8Array) => sha256(data).buffer
      })
    ],
    // The RN polyfill mobile bundles is this same pure implementation of the same encoding.
    ['buffer', partialNativeModule('buffer', { Buffer })],
    // One pinned platform per recording; `platform` is golden provenance, not a compared field.
    [
      'react-native',
      partialNativeModule('react-native', {
        Platform: { OS: 'ios' },
        AppState: { currentState: 'active', addEventListener: silentNativeSubscription },
        BackHandler: { addEventListener: silentNativeSubscription },
        Keyboard: { dismiss: () => {} },
        useWindowDimensions: () => ({ width: 390, height: 844 }),
        ...reactNativeScreenMembers()
      })
    ],
    [
      '@quirky/expo-two-way-audio',
      partialNativeModule('@quirky/expo-two-way-audio', {
        addExpoTwoWayAudioEventListener: silentNativeSubscription,
        initialize: () => Promise.resolve(true),
        requestMicrophonePermissionsAsync: () => Promise.resolve({ granted: true }),
        tearDown: () => Promise.resolve(),
        toggleRecording: () => true
      })
    ],
    [
      'expo-haptics',
      partialNativeModule('expo-haptics', {
        impactAsync: () => Promise.resolve(),
        notificationAsync: () => Promise.resolve(),
        selectionAsync: () => Promise.resolve(),
        ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
        NotificationFeedbackType: { Error: 'error', Success: 'success' }
      })
    ],
    ['expo-clipboard', pasteboardNativeStore()],
    [
      'expo-keep-awake',
      partialNativeModule('expo-keep-awake', {
        activateKeepAwakeAsync: () => Promise.resolve(),
        deactivateKeepAwake: () => {}
      })
    ],
    ...screenNativeSubstitutes(),
    [
      '@react-native-async-storage/async-storage',
      nativeStoreModule('@react-native-async-storage/async-storage')
    ],
    ['expo-secure-store', nativeStoreModule('expo-secure-store')]
  ])
}
