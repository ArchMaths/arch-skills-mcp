import Foundation

/// Settings shared by the options panel (@AppStorage) and the converter (read at conversion time).
enum Pref {
    static let fill = "fill"                    // FillMode raw value
    static let tolerance = "tolerance"          // px
    static let gradientSteps = "gradientSteps"
    static let precision = "precision"          // inequality sampling, 0.5...20
    static let keepAxes = "keepAxes"
    static let hideSeams = "hideSeams"
    static let saveScript = "saveScript"
    static let destination = "destination"      // Destination raw value
    static let folderPath = "folderPath"
    static let timeout = "timeout"              // seconds per Arch step
    static let autoConvert = "autoConvert"

    static func register() {
        UserDefaults.standard.register(defaults: [
            fill: FillMode.polygons.rawValue, tolerance: 0.5, gradientSteps: 24, precision: 4.0,
            keepAxes: false, hideSeams: true, saveScript: false, destination: Destination.besideSVG.rawValue,
            folderPath: "", timeout: 30, autoConvert: true,
        ])
    }
}

enum FillMode: String, CaseIterable, Identifiable {
    case polygons, inequalities, flatten
    var id: String { rawValue }
    var title: String {
        switch self {
        case .polygons: "Polygons"
        case .inequalities: "Inequalities"
        case .flatten: "Flat regions"
        }
    }
    var detail: String {
        switch self {
        case .polygons: "Exact at any zoom and fastest to redraw. Needs Arch 2.0.09 or later."
        case .inequalities: "Shapes sampled on a pixel grid. Works in Arch 2.0.05 or later."
        case .flatten: "Non-overlapping colour regions with seam lines, for Arch builds before 12202."
        }
    }
}

enum Destination: String {
    case besideSVG, folder
}

/// One svg2arch run, decoded from its --json output.
struct ConversionResult {
    struct Message: Identifiable {
        enum Kind: Int { case error, warning, info }
        let id = UUID()
        let kind: Kind
        let text: String
        let line: Int?
    }
    var ok: Bool
    var messages: [Message] = []
    var stats: [String: Any] = [:]
    var outputURL: URL?
    var scriptURL: URL?
    var previewURL: URL?
    /// Where the drawing lies in the preview screenshot, as fractions of its size (top-left origin).
    var drawingRect: CGRect?
    var seconds: Double = 0

    func stat(_ key: String) -> Int? { (stats[key] as? NSNumber)?.intValue }
}

enum ConverterError: LocalizedError {
    case missingRuntime(String)
    case failed(String)
    case cancelled
    var errorDescription: String? {
        switch self {
        case .missingRuntime(let what): "The app is incomplete: \(what) is missing. Download it again."
        case .failed(let message): message
        case .cancelled: "Stopped."
        }
    }
}

/// Runs the bundled svg2arch.js with the bundled Node.js and Chromium. The CLI is the converter:
/// the app adds no conversion logic of its own, so its files are the same as the command line's.
final class Converter: @unchecked Sendable {
    private let lock = NSLock()
    private var process: Process?
    private var cancelled = false

    struct Runtime {
        let node: URL, script: URL, chromium: URL
        static func locate() throws -> Runtime {
            let res = Bundle.main.resourceURL!
            let rt = Runtime(node: res.appending(path: "node/bin/node"),
                             script: res.appending(path: "arch/src/svg2arch.js"),
                             chromium: res.appending(path: "chromium/chrome-headless-shell"))
            for (url, what) in [(rt.node, "Node.js"), (rt.script, "the converter"), (rt.chromium, "Chromium")]
            where !FileManager.default.fileExists(atPath: url.path) {
                throw ConverterError.missingRuntime(what)
            }
            return rt
        }
    }

    /// Arguments for svg2arch from the current settings.
    static func options(_ d: UserDefaults = .standard) -> [String] {
        var args: [String] = []
        switch FillMode(rawValue: d.string(forKey: Pref.fill) ?? "") ?? .polygons {
        case .polygons: break
        case .inequalities: args += ["--no-polygons", "--precision", fmt(d.double(forKey: Pref.precision))]
        case .flatten: args += ["--flatten", "--precision", fmt(d.double(forKey: Pref.precision))]
        }
        args += ["--tolerance", fmt(d.double(forKey: Pref.tolerance))]
        args += ["--gradient-steps", String(max(1, d.integer(forKey: Pref.gradientSteps)))]
        if d.bool(forKey: Pref.keepAxes) { args.append("--axes") }
        if !d.bool(forKey: Pref.hideSeams) { args.append("--no-seams") }
        args += ["--timeout", String(max(5, d.integer(forKey: Pref.timeout)))]
        return args
    }

    /// Arch shows the SVG's <title> as the file's name; without one, use the file's name rather than "SVG drawing".
    static func titleOption(_ svg: URL) -> [String] {
        guard svg.pathExtension.lowercased() == "svg", let data = try? Data(contentsOf: svg) else { return [] }
        let text = String(decoding: data.prefix(1 << 20), as: UTF8.self)
        if text.range(of: "<title[\\s>]", options: .regularExpression) != nil { return [] }
        return ["--title", svg.deletingPathExtension().lastPathComponent]
    }

    private static func fmt(_ v: Double) -> String {
        v == v.rounded() ? String(Int(v)) : String(format: "%g", v)
    }

    /// Converts `svg`, writing the save file to `output` (and the scene script to `script`) only when Arch
    /// reports no errors. Blocks until done; call off the main thread.
    func convert(svg: URL, output: URL, script: URL, preview: URL, options: [String]) throws -> ConversionResult {
        let rt = try Runtime.locate()
        let start = Date()
        let p = Process()
        p.executableURL = rt.node
        p.arguments = [rt.script.path, svg.path, "-o", output.path, "-s", script.path,
                       "--png", preview.path, "--json"] + options + Self.titleOption(svg)
        var env = ProcessInfo.processInfo.environment
        env["ARCH_BROWSER_PATH"] = rt.chromium.path
        env.removeValue(forKey: "ARCH_HTML")
        env.removeValue(forKey: "NODE_OPTIONS")
        p.environment = env
        p.currentDirectoryURL = preview.deletingLastPathComponent()
        let out = Pipe(), err = Pipe()
        p.standardOutput = out
        p.standardError = err
        p.standardInput = FileHandle.nullDevice

        lock.lock()
        if cancelled { lock.unlock(); throw ConverterError.cancelled }
        do { try p.run() } catch { lock.unlock(); throw error }
        process = p
        lock.unlock()
        defer { lock.lock(); process = nil; lock.unlock() }

        // Read both pipes at once: a full stderr pipe would otherwise stall the process.
        var outData = Data(), errData = Data()
        let group = DispatchGroup()
        group.enter()
        DispatchQueue.global().async { outData = out.fileHandleForReading.readDataToEndOfFile(); group.leave() }
        group.enter()
        DispatchQueue.global().async { errData = err.fileHandleForReading.readDataToEndOfFile(); group.leave() }
        group.wait()
        p.waitUntilExit()

        lock.lock()
        let wasCancelled = cancelled
        lock.unlock()
        if wasCancelled { throw ConverterError.cancelled }

        let stderrText = String(decoding: errData, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let json = try? JSONSerialization.jsonObject(with: outData) as? [String: Any] else {
            // Exit code 2: usage or input problem (unreadable SVG, unwritable folder, ...), told on stderr.
            let text = stderrText.isEmpty ? "svg2arch stopped with exit code \(p.terminationStatus)." : Self.clean(stderrText)
            throw ConverterError.failed(text)
        }
        return Self.decode(json, ok: p.terminationStatus == 0, output: output, script: script, preview: preview,
                           seconds: Date().timeIntervalSince(start))
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let p = process
        lock.unlock()
        guard let p, p.isRunning else { return }
        p.terminate()   // Playwright closes Chromium on SIGTERM
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) {
            if p.isRunning { kill(p.processIdentifier, SIGKILL) }
        }
    }

    func waitForExit(timeout: TimeInterval) {
        lock.lock(); let p = process; lock.unlock()
        let deadline = Date().addingTimeInterval(timeout)
        while let p, p.isRunning, Date() < deadline { usleep(50_000) }
    }

    private static func decode(_ json: [String: Any], ok: Bool, output: URL, script: URL, preview: URL,
                               seconds: Double) -> ConversionResult {
        let conversion = json["conversion"] as? [String: Any] ?? [:]
        let build = json["build"] as? [String: Any] ?? [:]
        var result = ConversionResult(ok: ok && (build["ok"] as? Bool ?? false))
        result.stats = conversion["stats"] as? [String: Any] ?? [:]
        result.seconds = seconds
        func lineMessages(_ any: Any?, _ kind: ConversionResult.Message.Kind) {
            for case let m as [String: Any] in any as? [Any] ?? [] {
                let line = (m["line"] as? NSNumber)?.intValue
                result.messages.append(.init(kind: kind, text: clean(m["message"] as? String ?? ""), line: line.flatMap { $0 > 0 ? $0 : nil }))
            }
        }
        lineMessages(build["errors"], .error)
        for case let w as String in conversion["warnings"] as? [Any] ?? [] { result.messages.append(.init(kind: .warning, text: clean(w), line: nil)) }
        lineMessages(build["warnings"], .warning)
        for case let i as String in conversion["info"] as? [Any] ?? [] { result.messages.append(.init(kind: .info, text: clean(i), line: nil)) }
        let fm = FileManager.default
        if result.ok, fm.fileExists(atPath: output.path) { result.outputURL = output }
        if fm.fileExists(atPath: script.path) { result.scriptURL = script }
        if fm.fileExists(atPath: preview.path) {
            result.previewURL = preview
            result.drawingRect = drawingRect(view: build["view"] as? [String: Any], viewBox: result.stats["viewBox"] as? [String: Any])
        }
        if !ok && !result.messages.contains(where: { $0.kind == .error }) {
            result.messages.insert(.init(kind: .error, text: "Arch could not build the drawing.", line: nil), at: 0)
        }
        return result
    }

    /// The SVG's viewBox in the screenshot. svg2arch places SVG point (x, y) at Arch point (x, -y), and the
    /// build reports where Arch's origin is on screen and how many pixels one unit takes.
    private static func drawingRect(view: [String: Any]?, viewBox: [String: Any]?) -> CGRect? {
        func num(_ any: Any?) -> Double? { (any as? NSNumber)?.doubleValue }
        guard let view, let viewBox, view["dimension"] as? String == "2d",
              let width = num(view["width"]), let height = num(view["height"]), width > 0, height > 0,
              let origin = view["origin"] as? [String: Any], let ox = num(origin["x"]), let oy = num(origin["y"]),
              let bx = num(viewBox["x"]), let by = num(viewBox["y"]), let bw = num(viewBox["width"]), let bh = num(viewBox["height"])
        else { return nil }
        let units = view["axisUnits"] as? [String: Any]
        guard let ux = num(units?["x"]) ?? num(view["unit"]), let uy = num(units?["y"]) ?? num(view["unit"]) else { return nil }
        let x0 = ox + bx * ux, x1 = ox + (bx + bw) * ux
        let y0 = oy + by * uy, y1 = oy + (by + bh) * uy
        let pad = 0.03 * max(x1 - x0, y1 - y0)
        let rect = CGRect(x: (x0 - pad) / width, y: (y0 - pad) / height, width: (x1 - x0 + 2 * pad) / width,
                          height: (y1 - y0 + 2 * pad) / height).intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard rect.width.isFinite, rect.height.isFinite, rect.width > 0.02, rect.height > 0.02 else { return nil }
        return rect
    }

    /// The CLI's messages name its flags; name the app's settings instead.
    static func clean(_ text: String) -> String {
        var s = text
        let names = [("(CLI: --timeout)", "(raise the Time limit in the options)"),
                     ("--precision", "Precision"), ("--tolerance", "Tolerance"), ("--gradient-steps", "Gradient bands"),
                     ("--timeout", "Time limit"), ("--no-polygons", "the Inequalities fill"),
                     ("--flatten", "the Flat regions fill"), ("--max-edges", "the edge limit")]
        for (flag, name) in names { s = s.replacingOccurrences(of: flag, with: name) }
        return s
    }
}
