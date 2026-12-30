import type { Meta, StoryObj } from '@storybook/react-vite'
import { Suspense } from 'react'
import { expect, waitFor } from 'storybook/test'
import { EditorContent } from '@/components/editor/EditorContent'
import ImageViewer from '@/components/editor/ImageViewer'
import MediaViewer from '@/components/editor/MediaViewer'
import type { OpenFile } from '@/store/slices/editor'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  imageBytes,
  samplePdf,
  silentAudioUrl,
  storyEditorProps,
  storyFile,
  storyPath,
  videoUrl
} from './editor-data'

type Args = {
  scenario:
    | 'image'
    | 'imageLoading'
    | 'imageFailed'
    | 'pdf'
    | 'pdfFailed'
    | 'audio'
    | 'video'
    | 'codec'
    | 'binary'
    | 'binaryMarkdown'
}
const audioUrl = silentAudioUrl()
const pdfBytes = samplePdf()

function MediaPane({
  scenario,
  environment
}: Args & { environment: StoryEnvironment }): React.JSX.Element {
  let viewer: React.JSX.Element
  if (scenario === 'binary' || scenario === 'binaryMarkdown') {
    const markdown = scenario === 'binaryMarkdown'
    const file = {
      ...storyFile(
        storyPath(markdown ? 'archive.md' : 'archive.bin', environment),
        markdown ? 'markdown' : 'plaintext'
      ),
      mode: markdown ? 'markdown-preview' : 'edit'
    } satisfies OpenFile
    viewer = <EditorContent {...storyEditorProps(file, { content: '', isBinary: true })} />
  } else if (scenario === 'audio' || scenario === 'video' || scenario === 'codec') {
    const audio = scenario === 'audio'
    viewer = (
      <MediaViewer
        src={
          audio ? audioUrl : scenario === 'video' ? videoUrl : 'data:video/webm;base64,bm90IHZpZGVv'
        }
        mimeType={audio ? 'audio/wav' : 'video/webm'}
        filePath={storyPath(audio ? 'speaker-check.wav' : 'preview.webm', environment)}
      />
    )
  } else if (scenario === 'pdf' || scenario === 'pdfFailed') {
    viewer = (
      <ImageViewer
        content={scenario === 'pdf' ? pdfBytes : 'bm90IGEgcGRm'}
        filePath={storyPath('release-report.pdf', environment)}
        mimeType="application/pdf"
      />
    )
  } else {
    viewer = (
      <ImageViewer
        content={
          scenario === 'image' ? imageBytes : scenario === 'imageFailed' ? 'bm90IGFuIGltYWdl' : ''
        }
        mimeType={scenario === 'image' ? 'image/svg+xml' : 'image/png'}
        filePath={storyPath(scenario === 'image' ? 'landscape.svg' : 'landscape.png', environment)}
      />
    )
  }
  return (
    <div className="h-[530px] overflow-hidden rounded-md border bg-background">
      <Suspense fallback={null}>{viewer}</Suspense>
    </div>
  )
}

const meta: Meta<Args> = {
  title: 'Tools/Editor Media',
  render: ({ scenario }, { globals }) => (
    <MediaPane key={scenario} scenario={scenario} environment={storyEnvironment(globals)} />
  )
}
export default meta
type Story = StoryObj<Args>

export const ImagePreview: Story = {
  args: { scenario: 'image' },
  play: async ({ canvas, userEvent }) => {
    const image = await canvas.findByRole('img', { name: /landscape\.svg$/ })
    await expect(image).toBeVisible()
    const actualSize = canvas.getByTitle('Actual size')
    const start = actualSize.textContent
    await userEvent.click(canvas.getByRole('button', { name: 'Zoom in' }))
    await expect(actualSize).not.toHaveTextContent(start ?? '—')
    await userEvent.click(canvas.getByRole('button', { name: 'Fit to view' }))
    await expect(actualSize).toHaveTextContent(start ?? '—')
  }
}

export const LoadingImage: Story = {
  args: { scenario: 'imageLoading' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Loading preview...')).toBeVisible()
  }
}

export const FailedImage: Story = {
  args: { scenario: 'imageFailed' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Failed to load file preview')).toBeVisible()
  }
}

export const PdfPreview: Story = {
  args: { scenario: 'pdf' },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(canvas.getByText(/release-report\.pdf$/)).toBeVisible()
    await waitFor(
      async () => {
        await expect(canvasElement.querySelector('.pdfViewer canvas')).toBeVisible()
      },
      // The first page needs the bundled worker to start and decode the document.
      { container: canvasElement, timeout: 10_000 }
    )
    await userEvent.click(canvas.getByRole('button', { name: /^Find in PDF \(.+\)$/ }))
    await expect(await canvas.findByPlaceholderText('Find in page...')).toBeVisible()
  }
}

export const InvalidPdf: Story = {
  args: { scenario: 'pdfFailed' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Failed to load PDF preview')
  }
}

export const AudioPreview: Story = {
  args: { scenario: 'audio' },
  play: async ({ canvas }) => {
    const audio = canvas.getByLabelText(/speaker-check\.wav$/)
    await expect(audio).toBeVisible()
    await waitFor(async () => {
      await expect(audio).toHaveProperty('duration', 2)
    })
  }
}

export const VideoPreview: Story = {
  args: { scenario: 'video' },
  play: async ({ canvas }) => {
    const video = canvas.getByLabelText(/preview\.webm$/)
    await expect(video).toBeVisible()
    await waitFor(async () => {
      await expect(video).toHaveProperty('videoWidth', 160)
    })
  }
}

export const UnsupportedMedia: Story = {
  args: { scenario: 'codec' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      'Unable to play this media file.'
    )
  }
}

export const BinaryFile: Story = {
  args: { scenario: 'binary' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('Binary file — cannot display')).toBeVisible()
  }
}

export const BinaryMarkdownPreview: Story = {
  args: { scenario: 'binaryMarkdown' },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText('Markdown preview is unavailable for binary files.')
    ).toBeVisible()
  }
}
