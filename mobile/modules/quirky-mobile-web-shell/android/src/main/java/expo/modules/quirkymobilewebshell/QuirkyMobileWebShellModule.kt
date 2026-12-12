package expo.modules.quirkymobilewebshell

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.File

class QuirkyMobileWebShellModule : Module() {
  private val spare = MobileWebShellSpare()

  override fun definition() = ModuleDefinition {
    Name("QuirkyMobileWebShell")

    OnActivityEntersBackground { spare.clearOnMain() }
    OnActivityDestroys { spare.clearOnMain() }
    OnDestroy { spare.clearOnMain() }

    Function("generationStoreDirectory") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val directory = File(context.filesDir, "mobile-web")
      val legacy = File(context.cacheDir, "mobile-web")
      if (!directory.exists() && legacy.isDirectory) {
        check(legacy.renameTo(directory)) { "Could not move the page build cache" }
      }
      check(directory.isDirectory || directory.mkdirs()) { "Could not create the page build folder" }
      Uri.fromFile(directory).toString()
    }

    // Match Expo FileSystem's cache provider and only grant access to staged PDFs.
    AsyncFunction("presentPdf") { uri: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val pdf = Uri.parse(uri)
      resolveMobileWebShellStagedFile(
        scheme = pdf.scheme,
        authority = pdf.encodedAuthority,
        encodedPath = pdf.encodedPath,
        packageName = activity.packageName,
        cacheDir = activity.cacheDir,
        stagedDirectory = MOBILE_WEB_SHELL_PDF_STAGED_DIRECTORY
      ) ?: throw CodedException("native_pdf_invalid_uri", "Invalid staged PDF", null)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(pdf, "application/pdf")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      try {
        activity.startActivity(intent)
      } catch (error: ActivityNotFoundException) {
        // The bridge forwards this code to the page as a refusal it can name.
        throw CodedException("native_pdf_no_viewer", "No installed app opens PDFs", error)
      }
    }

    // Same staged ownership as presentPdf, under the handoff folder the shell downloads into.
    AsyncFunction("handOffFile") { uri: String, mime: String, share: Boolean ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val file = Uri.parse(uri)
      resolveMobileWebShellStagedFile(
        scheme = file.scheme,
        authority = file.encodedAuthority,
        encodedPath = file.encodedPath,
        packageName = activity.packageName,
        cacheDir = activity.cacheDir,
        stagedDirectory = MOBILE_WEB_SHELL_FILE_HANDOFF_STAGED_DIRECTORY
      ) ?: throw CodedException("native_file_invalid_uri", "Invalid staged file", null)
      val intent = Intent(if (share) Intent.ACTION_SEND else Intent.ACTION_VIEW).apply {
        if (share) {
          type = mime
          putExtra(Intent.EXTRA_STREAM, file)
          clipData = ClipData.newRawUri("Quirky file", file)
        } else {
          setDataAndType(file, mime)
        }
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(if (share) Intent.createChooser(intent, null) else intent)
    }

    View(QuirkyMobileWebShellView::class) {
      Events("onLoadState", "onBridgeMessage", "onExternalNavigation")

      Prop("generationDirectory") { view: QuirkyMobileWebShellView, value: String ->
        view.setGenerationDirectory(value)
      }

      Prop("sessionId") { view: QuirkyMobileWebShellView, value: String ->
        view.setSessionId(value)
      }

      Prop("bridgeEnabled") { view: QuirkyMobileWebShellView, value: Boolean ->
        view.setBridgeEnabled(value)
      }

      AsyncFunction("postBridgeMessage") { view: QuirkyMobileWebShellView, json: String ->
        view.postBridgeMessage(json)
      }

      AsyncFunction("prewarmNextPage") { view: QuirkyMobileWebShellView ->
        appContext.currentActivity?.let { view.prewarmNextPage(spare, it) }
        Unit
      }

      OnViewDidUpdateProps { view: QuirkyMobileWebShellView ->
        view.propsDidUpdate(spare, appContext.currentActivity)
      }

      OnViewDestroys { view: QuirkyMobileWebShellView ->
        view.destroyWebView()
      }
    }
  }
}

private const val MOBILE_WEB_SHELL_PDF_STAGED_DIRECTORY = "quirky-pdf"
private const val MOBILE_WEB_SHELL_FILE_HANDOFF_STAGED_DIRECTORY = "quirky-file-handoff"
private const val MOBILE_WEB_SHELL_STAGED_URI_PREFIX = "/cached_expo_files/"

/**
 * The file a staged content URI names, or null when it is not one this app staged.
 *
 * The URI is reduced to its components so the decision needs no `android.net.Uri` to test: only
 * this app's FileSystem provider, only under the cache folder the caller stages into, and only a
 * real file there — canonical, so a `..` or a symlink out of that folder is a refusal.
 */
internal fun resolveMobileWebShellStagedFile(
  scheme: String?,
  authority: String?,
  encodedPath: String?,
  packageName: String,
  cacheDir: File,
  stagedDirectory: String
): File? {
  if (scheme != "content") return null
  if (authority != "$packageName.FileSystemFileProvider") return null
  if (encodedPath == null || !encodedPath.startsWith(MOBILE_WEB_SHELL_STAGED_URI_PREFIX)) return null
  val relative = decodeMobileWebShellStagedPath(
    encodedPath.removePrefix(MOBILE_WEB_SHELL_STAGED_URI_PREFIX)
  )
  if (relative.isEmpty() || relative.contains('\u0000')) return null
  val cache = cacheDir.canonicalFile
  val stagedPath = File(cache, stagedDirectory).path + File.separator
  val file = File(cache, relative).canonicalFile
  if (!file.path.startsWith(stagedPath) || !file.isFile) return null
  return file
}

/** Percent-decoding only: a literal `+` in a staged name is a plus, never a space. */
private fun decodeMobileWebShellStagedPath(encoded: String): String {
  val bytes = ByteArrayOutputStream(encoded.length)
  var index = 0
  while (index != encoded.length) {
    val char = encoded[index]
    val high = if (char == '%' && index + 2 < encoded.length) {
      Character.digit(encoded[index + 1], 16)
    } else {
      -1
    }
    val low = if (high >= 0) Character.digit(encoded[index + 2], 16) else -1
    if (high >= 0 && low >= 0) {
      bytes.write(high * 16 + low)
      index += 3
    } else {
      bytes.write(char.toString().toByteArray(Charsets.UTF_8))
      index++
    }
  }
  return String(bytes.toByteArray(), Charsets.UTF_8)
}
