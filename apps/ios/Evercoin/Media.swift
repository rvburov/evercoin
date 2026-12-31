import SwiftUI
import AVFoundation
import ImageIO
import UniformTypeIdentifiers
import UIKit

private struct ExportFile: FileDocument {
    static var readableContentTypes: [UTType] { [.json, .commaSeparatedText] }
    let bytes: Data
    init(_ bytes: Data) { self.bytes = bytes }
    init(configuration: ReadConfiguration) throws { bytes = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: bytes) }
}

struct ExportButton: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let format: String
    var action: String? = nil
    @State private var file: ExportFile?
    @State private var presenting = false

    var body: some View {
        Button(tr(action == nil ? (format == "csv" ? "app.exportCsv" : "app.exportJson") : "assistant.download")) {
            session.fetch({ try await $0.export(book, format: format, action: action) }) { bytes in
                file = ExportFile(bytes)
                presenting = true
            }
        }.fileExporter(isPresented: $presenting, document: file, contentType: format == "csv" ? .commaSeparatedText : .json,
                       defaultFilename: "Evercoin." + format) { result in
            file = nil
            switch result {
            case .success: session.notice = "app.exported"
            case .failure: session.notice = "mobile.exportFailure"
            }
        }
    }
}

private enum Attachment {
    static func prepare(_ url: URL) throws -> Fields {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let limit = 10 * 1024 * 1024
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let bytes = try handle.read(upToCount: limit + 1) ?? Data()
        guard bytes.count <= limit else { throw APIFailure(key: "assistant.file.big") }
        var file: Fields = ["id": UUID().uuidString.lowercased()]
        if url.pathExtension.lowercased() == "pdf" && bytes.prefix(1024).range(of: Data("%PDF-".utf8)) != nil {
            file["kind"] = "pdf"
            file["name"] = "Evercoin.pdf"
            file["data"] = bytes.base64EncodedString()
            return file
        }
        let invalid = APIFailure(key: "assistant.file.unreadable")
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { throw invalid }
        func jpeg(_ side: Int, limit: Int) throws -> (CGImage, String) {
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: side]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { throw invalid }
            for quality in [0.88, 0.74, 0.60, 0.46] {
                if let data = UIImage(cgImage: image).jpegData(compressionQuality: CGFloat(quality)), data.count <= limit {
                    return (image, data.base64EncodedString())
                }
            }
            throw invalid
        }
        let (image, data) = try jpeg(1800, limit: 1500000)
        file["kind"] = "photo"
        file["name"] = "Evercoin.jpg"
        file["w"] = image.width
        file["h"] = image.height
        file["data"] = data
        file["thumb"] = try jpeg(280, limit: 80000).1
        return file
    }
}

@MainActor private final class Voice: ObservableObject {
    @Published var recording = false
    private var recorder: AVAudioRecorder?
    private var timeout: Task<Void, Never>?

    func start(_ session: MobileSession, finish: @escaping () -> Void) async {
        let granted = await AVAudioApplication.requestRecordPermission()
        guard granted, !Task.isCancelled else { if !granted { session.notice = "assistant.noMic" }; return }
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.record, mode: .default)
            try audio.setActive(true)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
            let config: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100,
                                           AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 64000]
            let capture = try AVAudioRecorder(url: url, settings: config)
            recorder = capture
            guard capture.record(forDuration: 176) else { throw APIFailure(key: "assistant.noMic") }
            recording = true
            timeout = Task {
                do { try await Task.sleep(for: .seconds(175)); finish() } catch {}
            }
        } catch {
            cancel()
            try? audio.setActive(false, options: .notifyOthersOnDeactivation)
            session.notice = "assistant.noMic"
        }
    }
    func cancel() { _ = stop(discard: true) }
    func stop(discard: Bool = false) -> Data? {
        timeout?.cancel()
        timeout = nil
        guard let live = recorder else { return nil }
        live.stop()
        recorder = nil
        recording = false
        defer {
            try? FileManager.default.removeItem(at: live.url)
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        if discard { return nil }
        return try? Data(contentsOf: live.url)
    }
}

struct MediaButtons: View {
    @ObservedObject var session: MobileSession
    @Binding var attachment: Fields?
    // «Слушать сразу при открытии» из настроек помощника
    var listenAtOnce = false
    let heard: (String, String?) -> Void
    @StateObject private var voice = Voice()
    @State private var picker = false
    @State private var permission: Task<Void, Never>?
    @Environment(\.scenePhase) private var phase

    private func stop() {
        guard let audio = voice.stop() else { return }
        session.fetch({ try await $0.transcribe(audio) }) { result in heard(result.0, result.1) }
    }

    var body: some View {
        HStack {
            if voice.recording {
                Button(tr("mobile.recordStop"), action: stop)
                Button(tr("common.cancel")) { voice.cancel() }
            } else if let file = attachment {
                Text(file.string("name"))
                Button(tr("mobile.removeFile")) { attachment = nil }
            } else {
                Button(tr("assistant.file.attach")) { picker = true }
                Button(tr("assistant.byVoice")) {
                    permission?.cancel()
                    permission = Task { await voice.start(session, finish: stop) }
                }
            }
        }
        .onChange(of: phase) { _, next in if next == .background { permission?.cancel(); voice.cancel() } }
        .task {
            guard listenAtOnce, !voice.recording, attachment == nil else { return }
            permission = Task { await voice.start(session, finish: stop) }
        }
        .onDisappear { permission?.cancel(); voice.cancel() }
        .fileImporter(isPresented: $picker, allowedContentTypes: [.image, .pdf]) { result in
            guard case let .success(url) = result else { return }
            session.fetch({ _ in
                try await Task.detached(priority: .userInitiated) { try Attachment.prepare(url) }.value
            }) { attachment = $0 }
        }
    }
}
