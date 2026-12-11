// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../../../shared/constants'
import type {
  SpeechModelManifest,
  SpeechModelState
} from '../../../../../shared/speech/speech-types'
import { TooltipProvider } from '../../ui/tooltip'
import { VoiceSpeechModelSection } from './VoiceSpeechModelSection'

const model: SpeechModelManifest = {
  id: 'local-model',
  label: 'Local Model',
  provider: 'local',
  type: 'whisper',
  language: 'en',
  languages: ['en'],
  streaming: true,
  sampleRate: 16000
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps a selected model usable until deletion succeeds, then shows it can be downloaded again', async () => {
  const ack = Promise.withResolvers<void>()
  const deleteModel = vi.fn(() => ack.promise)
  vi.stubGlobal('api', { speech: { deleteModel } })
  function Models() {
    const [status, setStatus] = useState<SpeechModelState['status']>('ready')
    return (
      <TooltipProvider>
        <VoiceSpeechModelSection
          voiceSettings={{ ...getDefaultVoiceSettings(), enabled: true, sttModel: model.id }}
          catalog={[model]}
          modelStates={[{ id: model.id, status }]}
          ratingLanguage="en"
          setUpModelId={undefined}
          setUpPending={false}
          onSetUp={() => {}}
          onUpdateVoiceSettings={() => {}}
          onOpenCloudSetup={() => {}}
          onRefreshModelStates={() => setStatus('not-downloaded')}
          cloudSettings={null}
        />
      </TooltipProvider>
    )
  }
  render(<Models />)
  const remove = screen.getByRole('button', { name: 'Delete Local Model' })
  fireEvent.click(remove)
  expect(screen.getByText('In use')).toBeVisible()
  expect(remove).toBeDisabled()
  fireEvent.click(remove)
  expect(deleteModel).toHaveBeenCalledExactlyOnceWith(model.id)
  await act(async () => ack.resolve())
  expect(screen.queryByText('In use')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Delete Local Model' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
})
