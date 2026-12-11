import { useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ImagePlus, X } from 'lucide-react-native'
import { useClipboardReader } from '../platform/clipboard'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  GITHUB_DRAFT_IMAGE_LIMIT,
  GITHUB_DRAFT_IMAGE_MAX_BYTES,
  INVALID_GITHUB_DRAFT_IMAGE,
  githubDraftImageBytes,
  parseGitHubDraftImageDataUrl
} from '../../../src/shared/github/draft-images'

type DraftScope = { owner: object; target: string }
type DraftImages = DraftScope & { urls: string[]; error?: string }
const NO_IMAGES: readonly string[] = []

export function useGitHubDraftClipboardImages(owner: object | null, target: string | null) {
  const { readImage } = useClipboardReader()
  const [draft, setDraft] = useState<DraftImages | null>(null)
  const [pending, setPending] = useState<DraftScope | null>(null)
  const active = useRef<DraftScope | null>(null)
  const request = useRef<DraftScope | null>(null)
  useLayoutEffect(() => {
    active.current = owner && target ? { owner, target } : null
    return () => {
      active.current = null
    }
  }, [owner, target])
  const current = draft?.owner === owner && draft.target === target ? draft : null
  const urls = current?.urls ?? NO_IMAGES
  return {
    urls,
    pending: pending?.owner === owner && pending.target === target,
    error: current?.error,
    clear: () =>
      setDraft((previous) =>
        previous?.owner === owner && previous.target === target ? null : previous
      ),
    remove: (index: number) => {
      setDraft((previous) =>
        previous?.owner === owner && previous.target === target
          ? { ...previous, urls: previous.urls.filter((_, i) => i !== index), error: undefined }
          : previous
      )
    },
    paste: async () => {
      const scope = active.current
      if (!scope || request.current === scope || urls.length >= GITHUB_DRAFT_IMAGE_LIMIT) {
        return
      }
      request.current = scope
      setPending(scope)
      try {
        const image = await readImage()
        if (active.current !== scope) {
          return
        }
        if (!image) {
          throw new Error('No image on the clipboard.')
        }
        const dataUrl = image.data.startsWith('data:')
          ? image.data
          : `data:image/png;base64,${image.data}`
        const parsed = parseGitHubDraftImageDataUrl(dataUrl)
        if (
          !parsed ||
          githubDraftImageBytes(parsed.base64) +
            urls.reduce((sum, url) => sum + githubDraftImageBytes(url, url.indexOf(',') + 1), 0) >
            GITHUB_DRAFT_IMAGE_MAX_BYTES
        ) {
          throw new Error(INVALID_GITHUB_DRAFT_IMAGE)
        }
        setDraft({ ...scope, urls: [...urls, dataUrl] })
      } catch (error) {
        if (active.current === scope) {
          setDraft({
            ...scope,
            urls: [...urls],
            error: error instanceof Error ? error.message : 'Could not paste the image.'
          })
        }
      } finally {
        if (request.current === scope) {
          request.current = null
          setPending(null)
        }
      }
    }
  }
}

type AttachmentState = ReturnType<typeof useGitHubDraftClipboardImages>

export function GitHubDraftClipboardImages({
  draft,
  disabled
}: {
  draft: AttachmentState
  disabled: boolean
}) {
  useMobileColorScheme()
  return (
    <View style={styles.group}>
      {draft.urls.map((_, index) => (
        <View key={index} style={styles.row}>
          <Text style={styles.label}>Pasted image {index + 1}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove image ${index + 1}`}
            hitSlop={6}
            disabled={disabled || draft.pending}
            onPress={() => draft.remove(index)}
          >
            <X size={14} color={colors.textSecondary} />
          </Pressable>
        </View>
      ))}
      {draft.urls.length < GITHUB_DRAFT_IMAGE_LIMIT ? (
        <Pressable
          accessibilityRole="button"
          style={styles.row}
          disabled={disabled || draft.pending}
          onPress={() => void draft.paste()}
        >
          <ImagePlus size={14} color={colors.textSecondary} />
          <Text style={styles.label}>
            {draft.pending ? 'Reading image…' : 'Paste image from clipboard'}
          </Text>
        </Pressable>
      ) : null}
      {draft.error ? (
        <Text accessibilityRole="alert" style={styles.label}>
          {draft.error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  group: { gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.xs },
  label: { color: colors.textSecondary }
}))
