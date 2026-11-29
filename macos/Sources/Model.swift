import SwiftUI
import AppKit
import UniformTypeIdentifiers

let helpURL = URL(string: "https://github.com/ArchMaths/arch-skills-mcp/blob/svg-to-arch-v1.0.0/macos/README.md")!

@Observable
@MainActor
final class ConversionItem: Identifiable {
    enum State: Equatable {
        case pending, converting, done, failed(String), stopped
    }
    let id = UUID()
    let svgURL: URL
    var state: State = .pending
    var result: ConversionResult?
    var startedAt: Date?
    /// Files this item wrote; converting it again may replace them, but never anyone else's file.
    var ownedOutputs: Set<String> = []
    @ObservationIgnored lazy var svgImage: NSImage? = NSImage(contentsOf: svgURL)
    @ObservationIgnored private var previewCache: (URL, NSImage)?
    @ObservationIgnored private var croppedCache: NSImage?

    init(svgURL: URL) { self.svgURL = svgURL }

    var name: String { svgURL.lastPathComponent }
    var outputURL: URL? { result?.outputURL }
    var isBusy: Bool { state == .converting }
    var isFinished: Bool { state == .done }
    /// Arch's screenshot of the converted file: the whole window, or only the drawing.
    func previewImage(whole: Bool) -> NSImage? {
        guard let url = result?.previewURL else { return nil }
        let full: NSImage
        if let (cached, image) = previewCache, cached == url { full = image } else {
            guard let image = NSImage(contentsOf: url) else { return nil }
            previewCache = (url, image)
            croppedCache = nil
            full = image
        }
        guard !whole, let rect = result?.drawingRect else { return full }
        if let croppedCache { return croppedCache }
        guard let cg = full.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return full }
        let px = CGRect(x: rect.minX * CGFloat(cg.width), y: rect.minY * CGFloat(cg.height),
                        width: rect.width * CGFloat(cg.width), height: rect.height * CGFloat(cg.height)).integral
        guard let part = cg.cropping(to: px) else { return full }
        let image = NSImage(cgImage: part, size: NSSize(width: part.width, height: part.height))
        croppedCache = image
        return image
    }
}

@Observable
@MainActor
final class AppModel {
    static let shared = AppModel()

    var items: [ConversionItem] = []
    var selection: ConversionItem.ID?
    var isRunning = false
    var showInspector = true
    @ObservationIgnored private var converter: Converter?
    @ObservationIgnored private var stopRequested = false
    @ObservationIgnored private let workDir: URL = {
        let dir = FileManager.default.temporaryDirectory.appending(path: "SVG to Arch \(ProcessInfo.processInfo.processIdentifier)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    private init() { Pref.register() }

    var selectedItem: ConversionItem? { items.first { $0.id == selection } }
    var hasPending: Bool { items.contains { if case .pending = $0.state { true } else { false } } }

    // MARK: Adding files

    static let svgTypes: [UTType] = [UTType(filenameExtension: "svg") ?? .svg, UTType(filenameExtension: "svgz")].compactMap { $0 }

    func chooseFiles() {
        let panel = NSOpenPanel()
        panel.title = "Add SVG Files"
        panel.prompt = "Add"
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = true
        panel.allowedContentTypes = Self.svgTypes + [.folder]
        guard panel.runModal() == .OK else { return }
        add(panel.urls)
    }

    /// Adds SVG files (and the SVG files inside folders), skipping ones already in the list.
    func add(_ urls: [URL]) {
        var found: [URL] = []
        for url in urls {
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else { continue }
            if isDir.boolValue {
                var inFolder: [URL] = []
                if let files = FileManager.default.enumerator(at: url, includingPropertiesForKeys: nil,
                                                              options: [.skipsHiddenFiles, .skipsPackageDescendants]) {
                    for case let f as URL in files where Self.isSVG(f) { inFolder.append(f) }
                }
                found += inFolder.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
            } else if Self.isSVG(url) {
                found.append(url)
            }
        }
        let known = Set(items.map { $0.svgURL.standardizedFileURL })
        let fresh = found.map(\.standardizedFileURL).filter { !known.contains($0) }
        var seen = Set<URL>()
        let newItems = fresh.filter { seen.insert($0).inserted }.map(ConversionItem.init)
        guard !newItems.isEmpty else {
            if let existing = found.first.flatMap({ f in items.first { $0.svgURL.standardizedFileURL == f.standardizedFileURL } }) {
                selection = existing.id
            }
            return
        }
        items += newItems
        selection = newItems.first?.id
        if UserDefaults.standard.bool(forKey: Pref.autoConvert) { convertPending() }
    }

    static func isSVG(_ url: URL) -> Bool { ["svg", "svgz"].contains(url.pathExtension.lowercased()) }

    func remove(_ item: ConversionItem) {
        if item.isBusy { stop() }
        items.removeAll { $0.id == item.id }
        if selection == item.id { selection = items.first?.id }
    }

    func removeFinished() {
        items.removeAll { $0.isFinished }
        if selectedItem == nil { selection = items.first?.id }
    }

    // MARK: Converting

    func convertPending() {
        guard !isRunning else { return }
        stopRequested = false
        isRunning = true
        Task { await runQueue() }
    }

    func reconvert(_ item: ConversionItem) {
        guard !item.isBusy else { return }
        item.state = .pending
        convertPending()
    }

    func reconvertSelection() {
        if let item = selectedItem { reconvert(item) }
    }

    func convertAllAgain() {
        for item in items where !item.isBusy { item.state = .pending }
        convertPending()
    }

    func stop(waitForExit: Bool = false) {
        stopRequested = true
        converter?.cancel()
        if waitForExit { converter?.waitForExit(timeout: 3) }
    }

    private func runQueue() async {
        defer { isRunning = false; converter = nil }
        while !stopRequested, let item = items.first(where: { $0.state == .pending }) {
            await convert(item)
        }
    }

    private func convert(_ item: ConversionItem) async {
        item.state = .converting
        item.startedAt = Date()
        let defaults = UserDefaults.standard
        let options = Converter.options(defaults)
        let output: URL
        do {
            output = try outputURL(for: item)
        } catch {
            item.state = .failed(error.localizedDescription)
            return
        }
        let saveScript = defaults.bool(forKey: Pref.saveScript)
        let jobDir = workDir.appending(path: item.id.uuidString)
        try? FileManager.default.createDirectory(at: jobDir, withIntermediateDirectories: true)
        let stem = output.deletingPathExtension().lastPathComponent
        let script = saveScript ? output.deletingPathExtension().appendingPathExtension("arch")
                                : jobDir.appending(path: "\(stem).arch")
        let preview = jobDir.appending(path: "preview-\(UUID().uuidString.prefix(8)).png")
        let converter = Converter()
        self.converter = converter
        let svg = item.svgURL
        let outcome: Result<ConversionResult, Error> = await Task.detached(priority: .userInitiated) {
            Result { try converter.convert(svg: svg, output: output, script: script, preview: preview, options: options) }
        }.value
        self.converter = nil
        switch outcome {
        case .success(let result):
            item.result = result
            if let out = result.outputURL { item.ownedOutputs.insert(out.path) }
            if saveScript, let s = result.scriptURL { item.ownedOutputs.insert(s.path) }
            item.state = result.ok ? .done : .failed(result.messages.first { $0.kind == .error }?.text ?? "Arch reported errors.")
        case .failure(ConverterError.cancelled):
            item.state = .stopped
        case .failure(let error):
            item.state = .failed(error.localizedDescription)
        }
    }

    /// Where the save file goes: `name.txt` beside the SVG or in the chosen folder. An existing file that this
    /// item did not write is kept, and the new file gets a numbered name instead ("name 2.txt").
    private func outputURL(for item: ConversionItem) throws -> URL {
        let defaults = UserDefaults.standard
        var folder = item.svgURL.deletingLastPathComponent()
        if Destination(rawValue: defaults.string(forKey: Pref.destination) ?? "") == .folder {
            let path = defaults.string(forKey: Pref.folderPath) ?? ""
            guard !path.isEmpty else { throw ConverterError.failed("Choose the folder for save files in the options, or save them beside the SVG files.") }
            folder = URL(fileURLWithPath: path, isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        let stem = item.svgURL.deletingPathExtension().lastPathComponent
        let saveScript = defaults.bool(forKey: Pref.saveScript)
        let fm = FileManager.default
        for n in 1... {
            let base = n == 1 ? stem : "\(stem) \(n)"
            let txt = folder.appending(path: base + ".txt"), arch = folder.appending(path: base + ".arch")
            let free = { (u: URL) in !fm.fileExists(atPath: u.path) || item.ownedOutputs.contains(u.path) }
            // Another item in this session may own the name too: treat its files as taken.
            let claimed = items.contains { $0.id != item.id && $0.ownedOutputs.contains(txt.path) }
            if free(txt) && (!saveScript || free(arch)) && !claimed { return txt }
        }
        fatalError("unreachable")
    }

    // MARK: Finder

    func reveal(_ item: ConversionItem) {
        if let out = item.outputURL { NSWorkspace.shared.activateFileViewerSelecting([out]) }
    }

    func revealSelection() {
        if let item = selectedItem { reveal(item) }
    }

    func chooseFolder() {
        let panel = NSOpenPanel()
        panel.title = "Folder for Save Files"
        panel.prompt = "Choose"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return }
        UserDefaults.standard.set(url.path, forKey: Pref.folderPath)
        UserDefaults.standard.set(Destination.folder.rawValue, forKey: Pref.destination)
    }

    func saveCopy(of item: ConversionItem) {
        guard let out = item.outputURL else { return }
        let panel = NSSavePanel()
        panel.title = "Save a Copy"
        panel.nameFieldStringValue = out.lastPathComponent
        panel.allowedContentTypes = [.plainText]
        guard panel.runModal() == .OK, let dest = panel.url else { return }
        do {
            if FileManager.default.fileExists(atPath: dest.path) { try FileManager.default.removeItem(at: dest) }
            try FileManager.default.copyItem(at: out, to: dest)
        } catch {
            NSAlert(error: error).runModal()
        }
    }

    func cleanUp() {
        try? FileManager.default.removeItem(at: workDir)
    }
}
