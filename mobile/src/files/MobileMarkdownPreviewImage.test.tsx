import { createElement } from 'react'
import type { ImageProps } from 'react-native'
import { act } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { MobileMarkdownPreviewImage } from './MobileMarkdownPreviewImage'

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Image: Object.assign((props: ImageProps) => createElement('Image', props), {
      getSize: (_uri: string, loaded: (width: number, height: number) => void) => loaded(600, 220)
    })
  })
)
vi.mock('../components/MobileLoadErrorState', () => ({ MobileLoadErrorState: 'LoadError' }))
vi.mock('../session/MobileNativeChatImageViewer', () => ({
  MobileNativeChatImageViewer: 'ImageViewer'
}))
const loader = vi.hoisted(() => vi.fn())
vi.mock('./mobile-markdown-image-source', () => ({ loadMarkdownPreviewImage: loader }))
afterEach(() => {
  vi.resetAllMocks()
})
const props = {
  client: null,
  worktreeId: 'wt',
  documentPath: 'notes.md',
  href: 'a.png',
  alt: 'Architecture'
}
const URI = 'data:image/png;base64,cG5n'

async function mountImage() {
  const tree = await mountTreeAsync(createElement(MobileMarkdownPreviewImage, props))
  return (type: string) => tree.root.find((node) => String(node.type) === type).props
}

it('shows the loaded image and expands it in the existing image viewer', async () => {
  loader.mockResolvedValue(URI)
  const only = await mountImage()
  expect(only('Image').source.uri).toBe(URI)
  expect(only('Image').style.aspectRatio).toBe(600 / 220)
  await act(async () => only('Pressable').onPress())
  expect(only('ImageViewer').uri).toBe(URI)
})

it('retries a refused image without hiding the surrounding document', async () => {
  loader
    .mockRejectedValueOnce(new Error('Unable to reach the desktop filesystem'))
    .mockResolvedValueOnce(URI)
  const only = await mountImage()
  expect(only('LoadError').message).toContain('Unable to reach')
  await act(async () => only('LoadError').onRetry())
  expect(only('Image').source.uri).toBe(URI)
})
