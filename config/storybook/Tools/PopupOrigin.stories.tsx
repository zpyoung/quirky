import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { describePopupOrigin } from '../../../src/main/browser/popup-origin-description'
import { MIN_POPUP_CONTENT_WIDTH } from '../../../src/main/browser/popup-window-minimum-size'
import {
  createPopupOriginBarDocument,
  POPUP_ORIGIN_BAR_HEIGHT
} from '../../../src/shared/browser-popup-origin-bar'
import { storyEnvironment } from '../environment'

type Args = { url: string; width: number }

const meta = {
  title: 'Tools/Browser/Popup Origin',
  parameters: { layout: 'padded' },
  args: { width: 480 },
  render: ({ url, width }, { globals }) => (
    // Same-origin access lets play inspect the bar; the sandbox never allows scripts.
    <iframe
      title="Browser popup origin"
      sandbox="allow-same-origin"
      srcDoc={createPopupOriginBarDocument(describePopupOrigin(url))}
      style={{
        display: 'block',
        width,
        maxWidth: '100%',
        height: POPUP_ORIGIN_BAR_HEIGHT,
        border: 0,
        colorScheme: storyEnvironment(globals).theme
      }}
    />
  )
} satisfies Meta<Args>

export default meta
type Story = StoryObj<Args>

function originStory(
  url: string,
  label: string,
  { insecure = false, clipped = false } = {}
): Story {
  return {
    args: { url, ...(clipped ? { width: MIN_POPUP_CONTENT_WIDTH } : {}) },
    play: async ({ canvasElement }) => {
      await waitFor(async () => {
        const frame = canvasElement.querySelector('iframe')
        const doc = frame?.contentDocument
        const origin = doc?.getElementById('origin')
        const warning = doc?.getElementById('insecure')
        await expect(origin).toBeVisible()
        await expect(origin?.textContent).toBe(label)
        if (insecure) {
          await expect(warning).toBeVisible()
          await expect(warning).toHaveTextContent('Not secure')
        } else {
          await expect(warning).not.toBeVisible()
        }
        if (clipped) {
          const clip = doc?.getElementById('origin-clip')
          await expect(clip).toBeVisible()
          if (clip) {
            await expect(clip.scrollWidth).toBeGreaterThan(clip.clientWidth)
            await expect(clip).toHaveStyle({ direction: 'rtl', textOverflow: 'ellipsis' })
          }
        }
      })
    }
  }
}

export const Secure = originStory(
  'https://accounts.example.test/oauth?code=sample#callback',
  'https://accounts.example.test'
)
export const InsecureHttp = originStory(
  'http://accounts.example.test/sign-in',
  'http://accounts.example.test',
  { insecure: true }
)
export const LoopbackHttp = originStory('http://localhost:3000/callback', 'http://localhost:3000')
export const Blank = originStory('about:blank', 'about:blank')
export const ProtocolOnly = originStory('data:text/plain,example', 'data:')
export const ErrorDocument = originStory('chrome-error://chromewebdata/', 'chrome-error:')
export const UnknownOrigin = originStory('invalid origin', 'unknown', { insecure: true })

const longOrigin =
  'https://regional-sign-in.staging.identity.enterprise.workspace.example.test:8443'
export const LongOrigin = originStory(`${longOrigin}/oauth`, longOrigin, { clipped: true })
