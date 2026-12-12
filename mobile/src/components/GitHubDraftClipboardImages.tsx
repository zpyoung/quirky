import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import { ImagePlus, X } from 'lucide-react-native'
import type { ClipboardReader } from '../platform/clipboard'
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

/** The device clipboard image reader, provided only by the session route, which alone
 *  declares `native.clipboard.read`. Everywhere else the browser's own user paste is the
 *  read instead, so the paste affordance stays wherever a paste can actually happen. */
export const GitHubDraftClipboardImagesContext = createContext<ClipboardReader['readImage'] | null>(
  null
)

export function useGitHubDraftClipboardImages(owner: object | null, target: string | null) {
  const readImage = useContext(GitHubDraftClipboardImagesContext)
  return useGitHubDraftClipboardImagesForReader(owner, target, readImage)
}

function useGitHubDraftClipboardImagesForReader(
  owner: object | null,
  target: string | null,
  readImage: ClipboardReader['readImage'] | null
) {
  const [draft, setDraft] = useState<DraftImages | null>(null)
  const [pending, setPending] = useState<DraftScope | null>(null)
  const active = useRef<DraftScope | null>(null)
  const request = useRef<DraftScope | null>(null)
  const urlsRef = useRef<readonly string[]>(NO_IMAGES)
  useLayoutEffect(() => {
    active.current = owner && target ? { owner, target } : null
    return () => {
      active.current = null
    }
  }, [owner, target])
  const current = draft?.owner === owner && draft.target === target ? draft : null
  const urls = current?.urls ?? NO_IMAGES
  useLayoutEffect(() => {
    urlsRef.current = urls
  }, [urls])
  const attachImage = useCallback((scope: DraftScope, dataUrl: string) => {
    const currentUrls = urlsRef.current
    const parsed = parseGitHubDraftImageDataUrl(dataUrl)
    if (
      !parsed ||
      githubDraftImageBytes(parsed.base64) +
        currentUrls.reduce(
          (sum, url) => sum + githubDraftImageBytes(url, url.indexOf(',') + 1),
          0
        ) >
        GITHUB_DRAFT_IMAGE_MAX_BYTES
    ) {
      setDraft({ ...scope, urls: [...currentUrls], error: INVALID_GITHUB_DRAFT_IMAGE })
      return
    }
    setDraft({ ...scope, urls: [...currentUrls, dataUrl] })
  }, [])
  const failImage = useCallback((scope: DraftScope, error: unknown) => {
    if (active.current === scope) {
      setDraft({
        ...scope,
        urls: [...urlsRef.current],
        error: error instanceof Error ? error.message : 'Could not paste the image.'
      })
    }
  }, [])
  // Standalone pages never reach the session reader: with no grant to ask the shell for, the
  // user's own paste (keyboard or context menu) is the read, and its image files attach here.
  useEffect(() => {
    if (
      readImage ||
      Platform.OS !== 'web' ||
      !owner ||
      !target ||
      typeof document === 'undefined'
    ) {
      return
    }
    const onPaste = (event: ClipboardEvent) => {
      const scope = active.current
      if (
        !scope ||
        scope.owner !== owner ||
        scope.target !== target ||
        request.current === scope ||
        urlsRef.current.length >= GITHUB_DRAFT_IMAGE_LIMIT
      ) {
        return
      }
      const item = [...(event.clipboardData?.items ?? [])].find(
        (candidate) => candidate.kind === 'file' && candidate.type.startsWith('image/')
      )
      const file = item?.getAsFile()
      if (!file) {
        return
      }
      event.preventDefault()
      request.current = scope
      setPending(scope)
      void (async () => {
        try {
          const dataUrl = await readAsDataUrl(file)
          if (active.current === scope) {
            attachImage(scope, dataUrl)
          }
        } catch (error) {
          failImage(scope, error)
        } finally {
          if (request.current === scope) {
            request.current = null
            setPending(null)
          }
        }
      })()
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [owner, target, readImage, attachImage, failImage])
  return {
    urls,
    available: readImage !== null || Platform.OS === 'web',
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
      if (
        !scope ||
        request.current === scope ||
        urlsRef.current.length >= GITHUB_DRAFT_IMAGE_LIMIT
      ) {
        return
      }
      request.current = scope
      setPending(scope)
      try {
        let dataUrl: string
        if (readImage) {
          const image = await readImage()
          if (active.current !== scope) {
            return
          }
          if (!image) {
            throw new Error('No image on the clipboard.')
          }
          dataUrl = image.data.startsWith('data:')
            ? image.data
            : `data:image/png;base64,${image.data}`
        } else {
          dataUrl = await readBrowserClipboardImage()
        }
        if (active.current !== scope) {
          return
        }
        attachImage(scope, dataUrl)
      } catch (error) {
        failImage(scope, error)
      } finally {
        if (request.current === scope) {
          request.current = null
          setPending(null)
        }
      }
    }
  }
}

async function readAsDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('Could not paste the image.'))
    reader.readAsDataURL(blob)
  })
}

// The button's read where no session reader exists: the async clipboard API answers only to
// this press, and where the page cannot use it the caller shows the same unavailable response
// the reader path shows for an empty pasteboard. The paste event above covers the rest.
async function readBrowserClipboardImage(): Promise<string> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clipboard || typeof clipboard.read !== 'function') {
    throw new Error('No image on the clipboard.')
  }
  const items = await clipboard.read()
  for (const item of items) {
    const type = item.types.find((candidate) => candidate.startsWith('image/'))
    if (type) {
      return await readAsDataUrl(await item.getType(type))
    }
  }
  throw new Error('No image on the clipboard.')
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
      {draft.available && draft.urls.length < GITHUB_DRAFT_IMAGE_LIMIT ? (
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
