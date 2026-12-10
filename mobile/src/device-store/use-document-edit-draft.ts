import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import { hashMarkdownContent } from '../../../src/shared/mobile-markdown-document'
import { createDeviceDraft } from './device-draft'
import { deviceRowKey } from './device-rows'

const documentDraftSchema = z.object({ content: z.string(), baseHash: z.string() })
type EditDraft = z.infer<typeof documentDraftSchema>

export function useDocumentEditDraft({
  hostId,
  documentId,
  base,
  content,
  editable,
  onRestore
}: {
  hostId?: string
  documentId: string | null
  base: string | null
  content: string
  editable: boolean
  onRestore: (value: string) => void
}) {
  const [saved, setSaved] = useState<{ key: string; draft: EditDraft } | null>(null)
  const key = hostId && documentId ? deviceRowKey('document-edit-v1', hostId, documentId) : null
  const owner = useMemo(() => {
    if (!hostId || !key) {
      return null
    }
    let pending: EditDraft | null = null
    let recovering = false
    let active = false
    return {
      setActive(value: boolean) {
        active = value
      },
      update(draft: EditDraft | null, baseContent: string | null, explicit = false): boolean {
        if (recovering && !explicit && pending?.content !== baseContent) {
          return false
        }
        recovering = false
        if (pending?.content === draft?.content && pending?.baseHash === draft?.baseHash) {
          return false
        }
        pending = draft
        return true
      },
      row: createDeviceDraft({
        hostId,
        key,
        snapshot: () => pending,
        restore: (value) => {
          const parsed = documentDraftSchema.safeParse(value)
          if (parsed.success && active) {
            recovering = true
            pending = parsed.data
            setSaved({ key, draft: parsed.data })
          }
        }
      })
    }
  }, [hostId, key])
  const baseHash = useMemo(() => (base === null ? null : hashMarkdownContent(base)), [base])
  const held = key && saved?.key === key ? saved.draft : null
  const offer = base === null || held?.content === base ? null : held
  useEffect(() => {
    if (owner) {
      owner.setActive(true)
      void owner.row.load()
      return () => owner.setActive(false)
    }
  }, [owner])
  useEffect(() => {
    if (!owner || baseHash === null || offer || (!editable && content !== base)) {
      return
    }
    let active = true
    void owner.row.load().then(() => {
      if (active && owner.update(content === base ? null : { content, baseHash }, base)) {
        owner.row.save()
      }
    })
    return () => {
      active = false
    }
  }, [owner, base, baseHash, content, editable, held, offer])

  const canRestore = editable && content === base && offer?.baseHash === baseHash
  return {
    offer: offer?.content ?? null,
    canRestore,
    restore: () => {
      if (offer && canRestore) {
        owner?.update(offer, base, true)
        onRestore(offer.content)
        setSaved(null)
      }
    },
    discard: () => {
      setSaved(null)
      if (owner) {
        owner.update(null, base, true)
        void owner.row.flush()
      }
    }
  }
}
