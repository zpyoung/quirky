package expo.modules.quirkymobilewebshell

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class QuirkyMobileWebShellModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("QuirkyMobileWebShell")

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

    // Takes a FileProvider content:// URI; the grant lets the chosen viewer read Quirky's cache file.
    AsyncFunction("presentPdf") { uri: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(Uri.parse(uri), "application/pdf")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      try {
        activity.startActivity(intent)
      } catch (error: ActivityNotFoundException) {
        // The bridge forwards this code to the page as a refusal it can name.
        throw CodedException("native_pdf_no_viewer", "No installed app opens PDFs", error)
      }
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

      OnViewDidUpdateProps { view: QuirkyMobileWebShellView ->
        view.propsDidUpdate()
      }

      OnViewDestroys { view: QuirkyMobileWebShellView ->
        view.destroyWebView()
      }
    }
  }
}
