import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  forgetMobileHostAgents,
  publishMobileHostAgentRows
} from '../session/mobile-host-agent-directory'
import { pluginAgentRow } from '../session/mobile-plugin-agent.test-fixture'
import { MobilePluginAgentIcon } from './MobilePluginAgentIcon'

vi.mock('react-native', () => ({ Image: 'Image' }))
vi.mock('lucide-react-native', () => ({ Bot: 'Bot' }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

const AGENT = 'pi-bolt-p0123456789'
const PNG = 'data:image/png;base64,AAAA'
let renderer: ReactTestRenderer | null = null

function render(): ReactTestRenderer {
  act(() => {
    renderer = create(createElement(MobilePluginAgentIcon, { agentId: AGENT, size: 16 }))
  })
  return renderer!
}

const images = () => renderer!.root.findAll((node) => String(node.type) === 'Image')
const generic = () => renderer!.root.findAll((node) => String(node.type) === 'Bot')

beforeEach(forgetMobileHostAgents)
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe("a plugin agent's icon", () => {
  it('draws a PNG only as an image source', () => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { icon: PNG })])
    render()
    expect(images()[0]!.props.source).toEqual({ uri: PNG })
    expect(generic()).toHaveLength(0)
  })

  it('draws the generic icon for an SVG and before the host is heard from', () => {
    render()
    expect(generic()).toHaveLength(1)
    act(() => {
      publishMobileHostAgentRows('host-1', [
        pluginAgentRow(AGENT, { icon: 'data:image/svg+xml;base64,AAAA' })
      ])
    })
    expect(images()).toHaveLength(0)
    expect(generic()).toHaveLength(1)
  })

  it('falls back to the generic icon when the image does not load', () => {
    publishMobileHostAgentRows('host-1', [pluginAgentRow(AGENT, { icon: PNG })])
    render()
    act(() => images()[0]!.props.onError())
    expect(generic()).toHaveLength(1)
  })
})
