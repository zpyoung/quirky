import ExpoModulesCore
import AVFoundation

let ON_MIC_DATA_EVENT_NAME = "onMicrophoneData"
let ON_INPUT_VOLUME_LEVEL_EVENT_NAME = "onInputVolumeLevelData"
let ON_RECORDING_CHANGE_EVENT_NAME = "onRecordingChange"
let ON_AUDIO_INTERRUPTION_EVENT_NAME = "onAudioInterruption"

public class ExpoTwoWayAudioModule: Module {
    private var audioEngine: AudioEngine?
    // OnDeviceSpeechController on iOS 26 and later; nil before, where every speech function answers unsupported.
    private var speech: AnyObject?
    public func definition() -> ModuleDefinition {
        let speechAvailability: AnyDefinition = AsyncFunction("speechAvailability") { (locale: String) async -> [String: Any] in
            await self.speechAvailability(locale)
        }
        let speechDownload: AnyDefinition = AsyncFunction("speechDownload") { (locale: String) async -> Bool in
            await self.downloadSpeech(locale)
        }
        let speechStart: AnyDefinition = AsyncFunction("speechStart") { (locale: String, sampleRate: Double) async -> [String: Any] in
            await self.startSpeech(locale, sampleRate)
        }
        let speechFinish: AnyDefinition = AsyncFunction("speechFinish") { () async throws -> String in
            try await self.finishSpeech()
        }

        let onCreate: AnyDefinition = OnCreate { [weak self] in
            guard let self else { return }
            let permissionsManager = self.appContext?.permissions
            EXPermissionsMethodsDelegate.register(
                [
                    MicrophonePermissionRequester()
                ],
                withPermissionsManager: permissionsManager
            )
            if #available(iOS 26.0, *) {
                self.speech = OnDeviceSpeechController { [weak self] name, body in
                    self?.sendEvent(name, body)
                }
            }
        }

        let onDestroy: AnyDefinition = OnDestroy { [weak self] in
            self?.cancelSpeech()
        }

        let initialize: AnyDefinition = AsyncFunction("initialize") { () -> Bool in
            do {
                if self.audioEngine != nil {
                    return true
                }
                self.audioEngine = try AudioEngine()
                self.setupMicrophoneCallback()
                self.setupInputAudioLevelCallback()
                self.setupAudioInterruptionCallback()
                return true
            } catch {
                print("Failed to initialize AudioEngine: \(error)")
                return false
            }
        }

        let isRecording: AnyDefinition = Function("isRecording") { () -> Bool in
            guard let audioEngine = self.audioEngine else {
                print("AudioEngine not initialized")
                return false
            }
            return audioEngine.isRecording
        }

        let toggleRecording: AnyDefinition = Function("toggleRecording") { (val: Bool) -> Bool in
            guard let audioEngine = self.audioEngine else {
                print("AudioEngine not initialized")
                return false
            }
            let isRecording = audioEngine.toggleRecording(val)
            self.sendEvent(
                ON_RECORDING_CHANGE_EVENT_NAME,
                [
                    "data": isRecording
                ])
            return isRecording
        }

        let getMicrophoneMode: AnyDefinition = Function("getMicrophoneModeIOS") { () -> String in
            if #available(iOS 15.0, *) {
                let mode = AVCaptureDevice.preferredMicrophoneMode.rawValue
                var micMode = ""

                switch mode {
                case 1:
                    micMode = MicrophoneMode.wideSpectrum.rawValue
                case 2:
                    micMode = MicrophoneMode.voiceIsolation.rawValue
                default:
                    micMode = MicrophoneMode.standard.rawValue
                }
                return micMode
            }
            print("Please update your ios")

            return ""
        }

        let setMicrophoneMode: AnyDefinition = Function("setMicrophoneModeIOS") { () -> Void in
            if #available(iOS 15, *) {
                if AVCaptureDevice.preferredMicrophoneMode != .voiceIsolation {
                    AVCaptureDevice.showSystemUserInterface(.microphoneModes)
                }
            } else {
                print("This code only runs on iOS 14 and lower")
            }
        }

        let tearDown: AnyDefinition = Function("tearDown") { () -> Void in
            self.audioEngine?.tearDown()
            self.audioEngine = nil
        }

        let restart: AnyDefinition = Function("restart") { () -> Void in
            _ = self.audioEngine?.toggleRecording(true)
            self.sendEvent(
                ON_RECORDING_CHANGE_EVENT_NAME,
                [
                    "data": self.audioEngine?.isRecording
                ])
        }

        let bypassVoiceProcessing: AnyDefinition = Function("bypassVoiceProcessing") { (bypass: Bool) -> Void in
            self.audioEngine?.bypassVoiceProcessing(bypass)
        }

        let getMicrophonePermissions: AnyDefinition = AsyncFunction("getMicrophonePermissionsAsync") { (promise: Promise) -> Void in
            EXPermissionsMethodsDelegate.getPermissionWithPermissionsManager(
                self.appContext?.permissions,
                withRequester: MicrophonePermissionRequester.self,
                resolve: promise.legacyResolver,
                reject: promise.legacyRejecter
            )
        }

        let requestMicrophonePermissions: AnyDefinition = AsyncFunction("requestMicrophonePermissionsAsync") { (promise: Promise) -> Void in
            EXPermissionsMethodsDelegate.askForPermission(
                withPermissionsManager: self.appContext?.permissions,
                withRequester: MicrophonePermissionRequester.self,
                resolve: promise.legacyResolver,
                reject: promise.legacyRejecter
            )
        }

        let speechFeed: AnyDefinition = Function("speechFeed") { (pcm: Data) -> Void in
            self.feedSpeech(pcm)
        }
        let speechCancel: AnyDefinition = Function("speechCancel") { () -> Void in
            self.cancelSpeech()
        }

        let events = Events([
            ON_MIC_DATA_EVENT_NAME,
            ON_INPUT_VOLUME_LEVEL_EVENT_NAME,
            ON_RECORDING_CHANGE_EVENT_NAME,
            ON_AUDIO_INTERRUPTION_EVENT_NAME,
            ON_SPEECH_TEXT_EVENT_NAME,
            ON_SPEECH_ERROR_EVENT_NAME,
            ON_SPEECH_DOWNLOAD_PROGRESS_EVENT_NAME,
        ])

        // Keep each binding out of the result builder's type inference on Expo SDK 55.
        return ModuleDefinitionBuilder.buildBlock(
            Name("ExpoTwoWayAudio"),
            onCreate,
            onDestroy,
            initialize,
            isRecording,
            toggleRecording,
            getMicrophoneMode,
            setMicrophoneMode,
            tearDown,
            restart,
            bypassVoiceProcessing,
            getMicrophonePermissions,
            requestMicrophonePermissions,
            speechAvailability,
            speechDownload,
            speechStart,
            speechFeed,
            speechFinish,
            speechCancel,
            events
        )
    }

    private func speechAvailability(_ locale: String) async -> [String: Any] {
        guard #available(iOS 26.0, *) else {
            return ["status": "unsupported", "locale": NSNull()]
        }
        return await OnDeviceSpeechController.availability(locale: locale)
    }

    private func downloadSpeech(_ locale: String) async -> Bool {
        guard #available(iOS 26.0, *), let speech = onDeviceSpeech() else {
            return false
        }
        return await speech.download(locale: locale)
    }

    private func startSpeech(_ locale: String, _ sampleRate: Double) async -> [String: Any] {
        guard #available(iOS 26.0, *), let speech = onDeviceSpeech() else {
            return ["started": false, "reason": "unsupported"]
        }
        return await speech.start(locale: locale, sampleRate: sampleRate)
    }

    private func feedSpeech(_ pcm: Data) {
        guard #available(iOS 26.0, *) else { return }
        onDeviceSpeech()?.feed(pcm)
    }

    private func finishSpeech() async throws -> String {
        guard #available(iOS 26.0, *), let speech = onDeviceSpeech() else {
            throw Exception(name: "OnDeviceSpeechException", description: "On-device speech needs iOS 26")
        }
        return try await speech.finish()
    }

    private func cancelSpeech() {
        guard #available(iOS 26.0, *) else { return }
        onDeviceSpeech()?.cancel()
    }

    @available(iOS 26.0, *)
    private func onDeviceSpeech() -> OnDeviceSpeechController? {
        speech as? OnDeviceSpeechController
    }

    private func setupMicrophoneCallback() {
        audioEngine?.onMicDataCallback = { [weak self] data in
            self?.sendEvent(
                ON_MIC_DATA_EVENT_NAME,
                [
                    "data": data
                ])
        }
    }

    private func setupInputAudioLevelCallback() {
        audioEngine?.onInputVolumeCallback = { [weak self] level in
            self?.sendEvent(
                ON_INPUT_VOLUME_LEVEL_EVENT_NAME,
                [
                    "data": level
                ])
        }
    }

    private func setupAudioInterruptionCallback() {
        audioEngine?.onAudioInterruptionCallback = { [weak self] data in
            self?.sendEvent(
                ON_AUDIO_INTERRUPTION_EVENT_NAME,
                [
                    "data": data
                ])
            self?.sendEvent(
                ON_RECORDING_CHANGE_EVENT_NAME,
                [
                    "data": self?.audioEngine?.isRecording
                ])
        }
    }

    enum MicrophoneMode: String, Enumerable {
        case standard
        case voiceIsolation
        case wideSpectrum
    }
}
