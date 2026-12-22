import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'

import { VoiceModelList } from './VoiceModelList'
import { cloudModelNeedsKey, type MobileSpeechModel } from '../dictation/mobile-dictation-setup'
import { dictationSetupSchema } from '../dictation/dictation-reply-schema'
import { translate } from '../i18n/mobile-i18n'

function cloud(id: string, status: MobileSpeechModel['status']): MobileSpeechModel {
  return { id, label: id, provider: 'openai', sizeBytes: null, status, progress: null }
}

// #31174: a cloud-only host (Windows or a managed SSH server) lists only OpenAI rows.
describe('VoiceModelList cloud models', () => {
  function render(models: MobileSpeechModel[], selectedModelId = '') {
    const onUseModel = vi.fn<(model: MobileSpeechModel) => void>()
    const { root } = mountTree(
      createElement(VoiceModelList, {
        setup: dictationSetupSchema.parse({
          enabled: true,
          dictationMode: 'toggle',
          selectedModelId,
          models
        }),
        disabled: false,
        busyAction: null,
        onUseModel,
        onDownload: vi.fn(),
        onDelete: vi.fn()
      })
    )
    const texts = root.findAll((n) => String(n.type) === 'Text').map((n) => n.props.children)
    const pressables = root.findAll((n) => String(n.type) === 'Pressable')
    return { texts, pressables, onUseModel }
  }

  it('offers a ready cloud model to pick, with nothing to delete', () => {
    const ready = cloud('openai-gpt-4o-mini-transcribe', 'ready')
    const { texts, pressables, onUseModel } = render([ready])
    expect(texts).toContain('Use')
    expect(pressables).toHaveLength(1)
    expect(pressables[0].props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: `Use ${ready.label}`,
      accessibilityState: { disabled: false }
    })
    act(() => pressables[0].props.onPress())
    expect(onUseModel).toHaveBeenCalledWith(ready)
  })

  it('marks the cloud model in use once picked', () => {
    const ready = cloud('openai-gpt-4o-mini-transcribe', 'ready')
    const { texts, pressables } = render([ready], ready.id)
    expect(texts).toContain('In use')
    expect(pressables).toHaveLength(0)
  })

  it('says where to add the key when the cloud model is not ready', () => {
    const { texts, pressables } = render([cloud('openai-gpt-4o-transcribe', 'not-downloaded')])
    expect(texts).toContain(cloudModelNeedsKey(translate))
    expect(pressables).toHaveLength(0)
  })
})
