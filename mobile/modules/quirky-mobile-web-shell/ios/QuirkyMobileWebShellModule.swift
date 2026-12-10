import ExpoModulesCore
import Foundation
import QuickLook
import UIKit

public class QuirkyMobileWebShellModule: Module {
  private var pdfPreview: MobileWebShellPdfPreview?

  public func definition() -> ModuleDefinition {
    Name("QuirkyMobileWebShell")

    Function("generationStoreDirectory") { () throws -> String in
      let files = FileManager.default
      let support = try files.url(
        for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
      )
      var directory = support.appendingPathComponent("mobile-web", isDirectory: true)
      if !files.fileExists(atPath: directory.path) {
        let cache = try files.url(
          for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false
        )
        let legacy = cache.appendingPathComponent("mobile-web", isDirectory: true)
        if files.fileExists(atPath: legacy.path) {
          try files.moveItem(at: legacy, to: directory)
        } else {
          try files.createDirectory(at: directory, withIntermediateDirectories: true)
        }
      }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
      return directory.absoluteString
    }

    AsyncFunction("presentPdf") { (url: URL) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        throw PdfPresenterUnavailableException()
      }
      let preview = MobileWebShellPdfPreview(url: url)
      let controller = QLPreviewController()
      controller.dataSource = preview
      self.pdfPreview = preview
      presenter.present(controller, animated: true)
    }.runOnQueue(.main)

    AsyncFunction("handOffFile") { (url: URL, _: String, share: Bool) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        throw PdfPresenterUnavailableException()
      }
      if share {
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = presenter.view
        controller.popoverPresentationController?.sourceRect = CGRect(
          x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0
        )
        presenter.present(controller, animated: true)
      } else {
        let preview = MobileWebShellPdfPreview(url: url)
        let controller = QLPreviewController()
        controller.dataSource = preview
        self.pdfPreview = preview
        presenter.present(controller, animated: true)
      }
    }.runOnQueue(.main)

    View(QuirkyMobileWebShellView.self) {
      Events("onLoadState", "onBridgeMessage", "onExternalNavigation")

      Prop("generationDirectory") { (view: QuirkyMobileWebShellView, value: String) in
        view.setGenerationDirectory(value)
      }

      Prop("sessionId") { (view: QuirkyMobileWebShellView, value: String) in
        view.setSessionId(value)
      }

      Prop("bridgeEnabled") { (view: QuirkyMobileWebShellView, value: Bool) in
        view.setBridgeEnabled(value)
      }

      AsyncFunction("postBridgeMessage") {
        (view: QuirkyMobileWebShellView, json: String, promise: Promise) in
        try view.postBridgeMessage(json, promise: promise)
      }

      OnViewDidUpdateProps { (view: QuirkyMobileWebShellView) in
        view.propsDidUpdate()
      }
    }
  }
}
