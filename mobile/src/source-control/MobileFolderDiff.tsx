import { useMemo, useState } from 'react'
import { FlatList, Image, Text } from 'react-native'
import { MobileDiffReviewLine } from '../components/MobileDiffReviewLine'
import { mobileDiffImageDataUri } from '../files/mobile-diff-image-preview'
import { buildMobileDiffLines } from '../session/mobile-diff-lines'
import {
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from '../session/mobile-file-syntax'
import type { MobileReviewGitDiffResult } from '../session/diff-review-reply-schema'
import { styles } from './mobile-source-control-styles'

const noStaleNotes = new Set<string>()

export function MobileFolderDiff({
  diff,
  path
}: {
  diff: MobileReviewGitDiffResult
  path: string
}) {
  const [failedImage, setFailedImage] = useState(false)
  const text = useMemo(() => {
    if (diff.kind !== 'text') {
      return null
    }
    const result = buildMobileDiffLines(diff.originalContent, diff.modifiedContent)
    return {
      ...result,
      lines: highlightMobileDiffLines(result.lines, resolveMobileSyntaxLanguage(path))
    }
  }, [diff, path])
  if (text) {
    return (
      <FlatList
        data={text.lines}
        keyExtractor={(_, index) => String(index)}
        renderItem={({ item }) => (
          <MobileDiffReviewLine
            line={item}
            active={false}
            comments={[]}
            staleCommentIds={noStaleNotes}
          />
        )}
        ListEmptyComponent={<Text style={styles.stateText}>No text changes</Text>}
      />
    )
  }
  if (diff.kind === 'binary' && !failedImage) {
    const uri = mobileDiffImageDataUri(diff)
    if (uri) {
      return (
        <Image
          source={{ uri }}
          style={{ flex: 1, width: '100%' }}
          resizeMode="contain"
          onError={() => setFailedImage(true)}
          accessibilityLabel="Changed image"
        />
      )
    }
  }
  return (
    <Text style={styles.stateText}>
      {diff.kind === 'too-large'
        ? 'Diff too large for mobile preview.'
        : 'This binary diff cannot be displayed on mobile.'}
    </Text>
  )
}
