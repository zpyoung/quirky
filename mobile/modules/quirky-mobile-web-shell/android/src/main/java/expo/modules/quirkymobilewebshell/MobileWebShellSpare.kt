package expo.modules.quirkymobilewebshell

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import java.security.SecureRandom

/** A single detached renderer per Expo runtime. The verified directory names both host and build. */
internal class MobileWebShellSpare {
  private data class Entry(
    val directory: String,
    val activity: Context,
    val document: MobileWebShellDocument
  )

  private val main = Handler(Looper.getMainLooper())
  private val expire = Runnable { clear() }
  private var entry: Entry? = null

  fun prewarm(directory: String, activity: Context) {
    val current = entry
    if (current?.directory == directory && current.activity === activity && current.document.canAdopt) {
      return
    }
    clear()
    val random = ByteArray(32).also(SecureRandom()::nextBytes)
    val originId = Base64.encodeToString(random, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    val document = MobileWebShellDocument(activity, originId, bridgeEnabled = true)
    entry = Entry(directory, activity, document)
    main.postDelayed(expire, 30_000)
    document.load(directory) { prepared ->
      if (!prepared) main.post { if (entry?.document === document) clear() }
    }
  }

  fun take(directory: String, activity: Context?): MobileWebShellDocument? {
    val current = entry ?: return null
    entry = null
    main.removeCallbacks(expire)
    if (current.directory == directory && current.activity === activity && current.document.canAdopt) {
      return current.document
    }
    current.document.destroy()
    return null
  }

  fun clear() {
    main.removeCallbacks(expire)
    val current = entry
    entry = null
    current?.document?.destroy()
  }

  // Expo can retire a module from outside the UI thread.
  fun clearOnMain() {
    if (Looper.myLooper() == Looper.getMainLooper()) clear() else main.post { clear() }
  }
}
