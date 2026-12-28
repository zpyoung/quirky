import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { saveHandoffTemplate } from '@/lib/fork-session-handoff/handoff-template-mutations'
import { useAppStore } from '@/store'
import { getHandoffTemplates } from './handoff-dialog-model'

export function useHandoffSteeringNote(
  open: boolean,
  configuredTemplates: Parameters<typeof getHandoffTemplates>[0],
  changeControl: () => void,
  setOperationError: (message: string | null) => void
) {
  const templates = useMemo(() => getHandoffTemplates(configuredTemplates), [configuredTemplates])
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null)
  const [steeringNote, setSteeringNote] = useState('')
  const selectedTemplate = templates.find((template) => template.id === selectedTemplateId) ?? null
  const generation = useRef(0)
  const cancelTemplateSave = useCallback(() => {
    generation.current += 1
  }, [])
  useEffect(() => {
    if (!open) {
      cancelTemplateSave()
    }
  }, [open, cancelTemplateSave])
  useEffect(() => {
    if (selectedTemplateId && !selectedTemplate) {
      setSelectedTemplateId(null)
    }
  }, [selectedTemplate, selectedTemplateId])
  const saveSteeringNoteAsTemplate = useCallback(
    async (name: string): Promise<boolean> => {
      const current = ++generation.current
      let template
      try {
        template = await saveHandoffTemplate({
          name,
          body: steeringNote,
          update: (updates) => useAppStore.getState().updateSettingsOrThrow(updates),
          readTemplates: () => useAppStore.getState().settings?.forkSessionHandoff?.templates
        })
      } catch (error) {
        setOperationError(error instanceof Error ? error.message : String(error))
        return false
      }
      if (!template || current !== generation.current) {
        return false
      }
      // Adopting the new template must not drop a previous one from the brief.
      if (!selectedTemplateId) {
        setSelectedTemplateId(template.id)
        setSteeringNote('')
      }
      setOperationError(null)
      changeControl()
      return true
    },
    [changeControl, selectedTemplateId, setOperationError, steeringNote]
  )
  return {
    templates,
    selectedTemplate,
    selectedTemplateId,
    setSelectedTemplateId,
    steeringNote,
    setSteeringNote,
    cancelTemplateSave,
    saveSteeringNoteAsTemplate
  }
}
