import AVFoundation
// Speech predates Sendable annotations; its audio request accepts buffers from the audio tap.
@preconcurrency import Speech
import Observation

@MainActor @Observable final class ConversationSpeech {
    var recording = false
    var starting = false
    var transcribing = false
    var level: Float = 0
    var startedAt: Date?
    private var capture = ConversationSpeechDraft()
    private var insert: (@MainActor @Sendable (String) -> Void)?
    private var finishTask: Task<Void, Never>?
    var error: String?
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    @ObservationIgnored private let awake: KeepAwake

    init(awake: KeepAwake = .shared) { self.awake = awake }

    func start(update: @escaping @MainActor @Sendable (String) -> Void) async {
        // A composer that left before this task ran must not open the microphone.
        guard !recording, !starting, !transcribing, !shownBy.isEmpty else { return }
        starting = true
        insert = update
        let currentGeneration = capture.begin()
        defer { if capture.generation == currentGeneration { starting = false } }
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--conversation-fixture-speech"), ProcessInfo.processInfo.arguments.contains("--conversation-stub") {
            if !ProcessInfo.processInfo.arguments.contains("--conversation-fixture-silence") {
                capture.receive("Keep the newest message in view.\n", generation: currentGeneration)
            }
            recording = true; startedAt = Date(); level = 0.4; error = nil
            awake.hold(self)
            return
        }
#endif
        let speech = await withCheckedContinuation { continuation in
            // Speech invokes this callback off the main actor; only resume the continuation here.
            SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status == .authorized) }
        }
        let microphone = await AVAudioApplication.requestRecordPermission()
        guard currentGeneration == capture.generation else { return }
        guard speech, microphone else { error = "Speech access is off. Use the keyboard or enable access in Settings."; Haptics.play(.error); return }
        guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable else {
            error = "Speech is unavailable. Use the keyboard."; Haptics.play(.error); return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            // iOS mutes haptics while recording unless the session allows them.
            try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            try session.setActive(true)
            let audio = AVAudioEngine()
            let buffer = SFSpeechAudioBufferRecognitionRequest()
            buffer.shouldReportPartialResults = true
            let input = audio.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { @Sendable [weak self] samples, _ in
                buffer.append(samples)
                guard let channel = samples.floatChannelData?[0], samples.frameLength > 0 else { return }
                var sum: Float = 0
                for index in 0..<Int(samples.frameLength) { sum += channel[index] * channel[index] }
                let level = min(1, sqrt(sum / Float(samples.frameLength)) * 8)
                Task { @MainActor [weak self] in
                    guard self?.capture.generation == currentGeneration, self?.recording == true else { return }
                    self?.level = level
                }
            }
            engine = audio; request = buffer
            recognition = recognizer.recognitionTask(with: buffer) { @Sendable [weak self] result, failure in
                let text = result?.bestTranscription.formattedString
                let final = result?.isFinal == true
                let failed = failure != nil
                Task { @MainActor [weak self] in
                    guard self?.capture.generation == currentGeneration else { return }
                    if let text { self?.capture.receive(text, generation: currentGeneration) }
                    if final || failed {
                        if self?.recording == true || self?.transcribing == true { self?.complete() }
                    }
                }
            }
            audio.prepare(); try audio.start()
            recording = true; startedAt = Date(); error = nil
            awake.hold(self)
            Haptics.play(.press)
        } catch { cancel(); self.error = "Speech could not start. Use the keyboard."; Haptics.play(.error) }
    }
    func stop() {
        guard recording else { return }
        recording = false; transcribing = true
        engine?.stop(); engine?.inputNode.removeTap(onBus: 0); engine = nil
        request?.endAudio()
        finishTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            self?.complete()
        }
    }
    private func complete(reportsSilence: Bool = true) {
        let words = capture.finish(generation: capture.generation) ?? ""
        let callback = insert
        cancel()
        if words.isEmpty { if reportsSilence { error = "No speech heard. Try again."; Haptics.play(.warning) } }
        else { callback?(words) }
    }
    /// Leaving keeps what was heard: the words so far go into the draft, as Stop puts them.
    /// Only Cancel discards them.
    func finish() {
        if recording || transcribing { complete(reportsSilence: false) } else { cancel() }
    }
    /// The composers that show this recorder now. The page and its own full conversation
    /// share one recorder, so it keeps going while either shows it. When the last composer
    /// goes, the recording finishes and keeps its words.
    @ObservationIgnored private var shownBy = Set<UUID>()
    func shown(by composer: UUID) { shownBy.insert(composer) }
    func hidden(by composer: UUID) {
        shownBy.remove(composer)
        if shownBy.isEmpty { finish() }
    }
    func cancel() {
        let hadSession = request != nil || engine != nil
        capture.cancel()
        finishTask?.cancel(); finishTask = nil
        engine?.stop(); engine?.inputNode.removeTap(onBus: 0)
        request?.endAudio(); recognition?.cancel()
        engine = nil; request = nil; recognition = nil; insert = nil
        recording = false; starting = false; transcribing = false; level = 0; startedAt = nil
        awake.release(self)
        if hadSession { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
}
