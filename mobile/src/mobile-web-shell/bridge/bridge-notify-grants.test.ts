import { describe, expect, it } from 'vitest'
import {
  BRIDGE_EXTERNAL_LINK_GRANT,
  BRIDGE_FAULT_GRANT,
  BRIDGE_NAVIGATE_BACK_NOTIFY
} from './bridge-envelope'
import { BRIDGE_HAPTICS_GRANT, BRIDGE_HAPTICS_NOTIFY } from './bridge-haptics-notify'
import { BRIDGE_PAGE_PAINTED } from './bridge-page-painted'
import { bridgeNotifyRefusal } from './bridge-notify-grants'

type Name = Parameters<typeof bridgeNotifyRefusal>[0]['name']
type Row = [Name, string[], 'ungranted' | null]

const FAULT = [BRIDGE_FAULT_GRANT]

describe('what the host will act on', () => {
  it.each<[Name, string[]]>([
    [BRIDGE_FAULT_GRANT, FAULT],
    ['foreground', FAULT],
    ['terminalViewport', FAULT],
    [BRIDGE_NAVIGATE_BACK_NOTIFY, ['navigate']],
    [BRIDGE_HAPTICS_NOTIFY, [BRIDGE_HAPTICS_GRANT]],
    [BRIDGE_PAGE_PAINTED, FAULT]
  ])('refuses %s from a page that has not been told anything', (name, granted) => {
    expect(bridgeNotifyRefusal({ name, initSent: false, granted })).toBe('before-ready')
  })

  it.each<Row>([
    [BRIDGE_FAULT_GRANT, [], 'ungranted'],
    [BRIDGE_FAULT_GRANT, FAULT, null],
    // the protocol's own names are not grants
    ['foreground', [], null],
    ['terminalViewport', [], null],
    [BRIDGE_PAGE_PAINTED, [], null],
    ['navigate', [], 'ungranted'],
    ['navigate', ['navigate'], null],
    ['storage', [], 'ungranted'],
    ['storage', ['storage'], null],
    // navigate-back rides `navigate`, and haptics rides a token: neither is its own grant
    [BRIDGE_NAVIGATE_BACK_NOTIFY, ['navigate'], null],
    [BRIDGE_NAVIGATE_BACK_NOTIFY, [], 'ungranted'],
    [BRIDGE_NAVIGATE_BACK_NOTIFY, [BRIDGE_NAVIGATE_BACK_NOTIFY], 'ungranted'],
    [BRIDGE_HAPTICS_NOTIFY, [], 'ungranted'],
    [
      BRIDGE_HAPTICS_NOTIFY,
      ['navigate', 'storage', BRIDGE_EXTERNAL_LINK_GRANT, BRIDGE_FAULT_GRANT],
      'ungranted'
    ],
    [BRIDGE_HAPTICS_NOTIFY, [BRIDGE_HAPTICS_GRANT], null],
    [BRIDGE_HAPTICS_NOTIFY, [BRIDGE_HAPTICS_NOTIFY], 'ungranted']
  ])('judges %s from a page granted %j as %s', (name, granted, refusal) => {
    expect(bridgeNotifyRefusal({ name, initSent: true, granted })).toBe(refusal)
  })
})
