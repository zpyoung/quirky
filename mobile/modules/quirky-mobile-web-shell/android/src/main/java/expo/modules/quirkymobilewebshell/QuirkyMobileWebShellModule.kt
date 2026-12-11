package expo.modules.quirkymobilewebshell

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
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
      val prefix = "/cached_expo_files/"
      val encodedPath = pdf.encodedPath
      if (pdf.scheme != ContentResolver.SCHEME_CONTENT ||
        pdf.encodedAuthority != "${activity.packageName}.FileSystemFileProvider" ||
        encodedPath == null || !encodedPath.startsWith(prefix)
      ) {
        throw CodedException("native_pdf_invalid_uri", "Invalid staged PDF", null)
      }
      val cache = activity.cacheDir.canonicalFile
      val stagedPath = File(cache, "quirky-pdf").path + File.separator
      val file = File(cache, Uri.decode(encodedPath.removePrefix(prefix))).canonicalFile
      if (!file.path.startsWith(stagedPath) || !file.isFile) {
        throw CodedException("native_pdf_invalid_uri", "Invalid staged PDF", null)
      }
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

    AsyncFunction("handOffFile") { uri: String, mime: String, share: Boolean ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val file = Uri.parse(uri)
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
