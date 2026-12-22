import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TextInput } from 'react-native'
import { mountTree } from '../test-support/mounted-react'
import { MobileBrowserAddressField } from './MobileBrowserAddressField'

const platform = vi.hoisted(() => ({ OS: 'ios' }))

vi.mock('./MobileBrowserLoadProgress', () => ({ MobileBrowserLoadProgress: () => null }))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({ Platform: platform })
)

function addressInput(os: string): Record<string, unknown> {
  platform.OS = os
  const renderer = mountTree(
    createElement(MobileBrowserAddressField, {
      disabled: false,
      focused: false,
      loading: false,
      loadFailed: false,
      onBlur: () => {},
      onChangeText: () => {},
      onFocus: () => {},
      onSubmit: () => {},
      value: 'https://dashboard.example'
    })
  )
  // the imported component, because a host-component string does not typecheck in `findByType`
  return renderer.root.findByType(TextInput).props
}

afterEach(() => {
  platform.OS = 'ios'
})

describe('the address field keyboard', () => {
  // a browser does not read `keyboardType`
  it('asks for the URL keyboard through inputMode on the web', () => {
    expect(addressInput('web').inputMode).toBe('url')
  })

  // `inputMode` would take precedence over the native URL keyboard
  it('leaves inputMode unset on both native platforms', () => {
    expect(addressInput('ios').inputMode).toBeUndefined()
    expect(addressInput('ios').keyboardType).toBe('url')
    expect(addressInput('android').inputMode).toBeUndefined()
    expect(addressInput('android').keyboardType).toBe('default')
  })
})
