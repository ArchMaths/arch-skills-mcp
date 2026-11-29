import SwiftUI
import AppKit

struct ContentView: View {
    @Environment(AppModel.self) private var model
    @State private var dropTargeted = false

    var body: some View {
        @Bindable var model = model
        NavigationSplitView {
            FileList()
                .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 380)
        } detail: {
            Group {
                if let item = model.selectedItem {
                    DetailView(item: item)
                } else if model.items.isEmpty {
                    DropZone(targeted: dropTargeted)
                } else {
                    ContentUnavailableView("No File Selected", systemImage: "doc.on.doc",
                                           description: Text("Select a file in the list to see how it converted."))
                }
            }
            .inspector(isPresented: $model.showInspector) {
                OptionsView()
                    .inspectorColumnWidth(min: 260, ideal: 290, max: 360)
            }
        }
        .navigationTitle("SVG to Arch")
        .navigationSubtitle(subtitle)
        .toolbar { toolbar }
        .dropDestination(for: URL.self) { urls, _ in
            model.add(urls)
            return true
        } isTargeted: { dropTargeted = $0 }
    }

    private var subtitle: String {
        let total = model.items.count
        guard total > 0 else { return "" }
        let saved = model.items.filter(\.isFinished).count
        let failed = model.items.filter { if case .failed = $0.state { true } else { false } }.count
        var parts = ["\(total) file\(total == 1 ? "" : "s")"]
        if saved > 0 { parts.append("\(saved) saved") }
        if failed > 0 { parts.append("\(failed) failed") }
        return parts.joined(separator: " · ")
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            Button { model.chooseFiles() } label: { Label("Add Files", systemImage: "plus") }
                .help("Add SVG files or folders (⌘O)")
            if model.isRunning {
                Button { model.stop() } label: { Label("Stop", systemImage: "stop.fill") }
                    .help("Stop converting (⌘.)")
            } else if model.hasPending {
                Button { model.convertPending() } label: { Label("Convert", systemImage: "play.fill") }
                    .help("Convert the waiting files (⌘R)")
            } else {
                Button { model.convertAllAgain() } label: { Label("Convert All Again", systemImage: "arrow.clockwise") }
                    .help("Convert every file again with the current options")
                    .disabled(model.items.isEmpty)
            }
            Button { model.showInspector.toggle() } label: { Label("Options", systemImage: "sidebar.right") }
                .help("Show or hide the conversion options")
        }
    }
}

// MARK: - File list

struct FileList: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        List(selection: $model.selection) {
            ForEach(model.items) { item in
                FileRow(item: item)
                    .tag(item.id)
                    .contextMenu {
                        Button("Show in Finder") { model.reveal(item) }.disabled(item.outputURL == nil)
                        Button("Convert Again") { model.reconvert(item) }.disabled(item.isBusy)
                        Divider()
                        Button("Remove from List") { model.remove(item) }
                    }
            }
        }
        .onDeleteCommand {
            if let item = model.selectedItem { model.remove(item) }
        }
        .overlay {
            if model.items.isEmpty {
                Text("No files yet")
                    .foregroundStyle(.tertiary)
            }
        }
    }
}

struct FileRow: View {
    let item: ConversionItem

    var body: some View {
        HStack(spacing: 10) {
            Thumbnail(image: item.svgImage)
                .frame(width: 40, height: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.name)
                    .lineLimit(1)
                    .truncationMode(.middle)
                StatusLine(item: item)
                    .font(.caption)
            }
        }
        .padding(.vertical, 3)
    }
}

struct StatusLine: View {
    let item: ConversionItem

    var body: some View {
        switch item.state {
        case .pending:
            Text("Waiting").foregroundStyle(.secondary)
        case .converting:
            HStack(spacing: 4) {
                ProgressView().controlSize(.mini)
                Text("Converting…").foregroundStyle(.secondary)
            }
        case .done:
            let warnings = item.result?.messages.filter { $0.kind == .warning }.count ?? 0
            if warnings > 0 {
                Label("Saved · \(warnings) warning\(warnings == 1 ? "" : "s")", systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
            } else {
                Label("Saved as \(item.outputURL?.lastPathComponent ?? "")", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
                    .lineLimit(1)
            }
        case .failed(let message):
            Label(message, systemImage: "xmark.octagon.fill")
                .foregroundStyle(.red)
                .lineLimit(1)
        case .stopped:
            Label("Stopped", systemImage: "stop.circle").foregroundStyle(.secondary)
        }
    }
}

struct Thumbnail: View {
    let image: NSImage?

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 4).fill(.white)
            if let image {
                Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit).padding(2)
            } else {
                Image(systemName: "doc").foregroundStyle(.tertiary)
            }
        }
        .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(.separator))
    }
}

// MARK: - Empty state

struct DropZone: View {
    @Environment(AppModel.self) private var model
    let targeted: Bool

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "square.and.arrow.down.on.square")
                .font(.system(size: 52, weight: .light))
                .foregroundStyle(targeted ? Color.accentColor : .secondary)
            Text("Drop SVG files or folders here")
                .font(.title2.weight(.medium))
            Text("Each drawing becomes an Arch save file (.txt): every shape is filled exactly, in its original colours and painting order, and checked by reopening it in Arch.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .frame(maxWidth: 420)
            Button("Choose Files…") { model.chooseFiles() }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .padding(.top, 6)
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            RoundedRectangle(cornerRadius: 18)
                .strokeBorder(style: StrokeStyle(lineWidth: 2, dash: [9, 7]))
                .foregroundStyle(targeted ? Color.accentColor : Color.secondary.opacity(0.35))
                .background(RoundedRectangle(cornerRadius: 18).fill(targeted ? Color.accentColor.opacity(0.06) : .clear))
                .padding(24)
        }
    }
}

// MARK: - Detail

struct DetailView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("previewWholeWindow") private var wholeWindow = false
    let item: ConversionItem

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header
                StatusBanner(item: item)
                HStack(alignment: .top, spacing: 16) {
                    PreviewPane(title: "SVG", image: item.svgImage, placeholder: "Can't show this SVG")
                    PreviewPane(title: "In Arch", image: item.previewImage(whole: wholeWindow),
                                placeholder: item.isBusy ? "Converting…" : "Not converted yet", busy: item.isBusy) {
                        if item.result?.drawingRect != nil {
                            Picker("Show", selection: $wholeWindow) {
                                Text("Drawing").tag(false)
                                Text("Arch window").tag(true)
                            }
                            .pickerStyle(.segmented)
                            .labelsHidden()
                            .controlSize(.small)
                            .fixedSize()
                            .help("Show only the drawing, or Arch's whole window as it opens the file")
                        }
                    }
                }
                if let result = item.result {
                    StatsView(result: result)
                    if !result.messages.isEmpty { MessagesView(messages: result.messages) }
                }
            }
            .padding(24)
            .frame(maxWidth: 1100, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 4) {
                Text(item.name).font(.title2.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                Text(item.svgURL.deletingLastPathComponent().path(percentEncoded: false).abbreviatingHome)
                    .font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
                    .textSelection(.enabled)
            }
            Spacer(minLength: 16)
            HStack(spacing: 8) {
                Button("Show in Finder") { model.reveal(item) }
                    .disabled(item.outputURL == nil)
                Button("Save a Copy…") { model.saveCopy(of: item) }
                    .disabled(item.outputURL == nil)
                if item.isBusy {
                    Button("Stop") { model.stop() }
                } else {
                    Button(item.result == nil && item.state == .pending ? "Convert" : "Convert Again") { model.reconvert(item) }
                        .keyboardShortcut(.defaultAction)
                }
            }
            .fixedSize()
        }
    }
}

struct StatusBanner: View {
    let item: ConversionItem

    var body: some View {
        Group {
            switch item.state {
            case .pending:
                banner("Waiting to convert.", systemImage: "clock", tint: .secondary)
            case .converting:
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let seconds = Int(context.date.timeIntervalSince(item.startedAt ?? context.date))
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Converting and checking in Arch… \(seconds) s")
                        Spacer()
                    }
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.08)))
                }
            case .done:
                if let out = item.outputURL {
                    banner("Saved as \(out.lastPathComponent)\(sizeText(out)) in “\(out.deletingLastPathComponent().lastPathComponent)”. Open it in Arch to view or edit it.",
                           systemImage: "checkmark.circle.fill", tint: .green)
                        .help(out.path(percentEncoded: false).abbreviatingHome)
                }
            case .failed(let message):
                banner(message, systemImage: "xmark.octagon.fill", tint: .red)
            case .stopped:
                banner("Stopped before the save file was written.", systemImage: "stop.circle", tint: .secondary)
            }
        }
    }

    private func sizeText(_ url: URL) -> String {
        guard let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize else { return "" }
        return " (" + ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file) + ")"
    }

    private func banner(_ text: String, systemImage: String, tint: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: systemImage).foregroundStyle(tint)
            Text(text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 8).fill(tint.opacity(0.1)))
    }
}

struct PreviewPane<Accessory: View>: View {
    let title: String
    let image: NSImage?
    let placeholder: String
    var busy = false
    @ViewBuilder var accessory: () -> Accessory

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title).font(.headline).foregroundStyle(.secondary)
                Spacer()
                accessory()
            }
            .frame(height: 22)
            ZStack {
                RoundedRectangle(cornerRadius: 10).fill(.white)
                if let image {
                    Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit).padding(8)
                } else {
                    VStack(spacing: 8) {
                        if busy { ProgressView() }
                        Text(placeholder).foregroundStyle(Color.gray)
                    }
                }
            }
            .aspectRatio(1.6, contentMode: .fit)
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.separator))
        }
        .frame(maxWidth: .infinity)
    }
}

extension PreviewPane where Accessory == EmptyView {
    init(title: String, image: NSImage?, placeholder: String, busy: Bool = false) {
        self.init(title: title, image: image, placeholder: placeholder, busy: busy) { EmptyView() }
    }
}

struct StatsView: View {
    let result: ConversionResult

    private var tiles: [(String, String)] {
        var tiles: [(String, String)] = []
        func add(_ label: String, _ key: String, hideZero: Bool = false) {
            guard let n = result.stat(key), !(hideZero && n == 0) else { return }
            tiles.append((label, n.formatted()))
        }
        add("Shapes", "regions")
        add("Polygons", "polygonEntries", hideZero: true)
        add("Vertices", "pointEntries", hideZero: true)
        add("Edges", "edges")
        add("Arch objects", "entries")
        add("Text boxes", "texts", hideZero: true)
        tiles.append(("Time", String(format: "%.1f s", result.seconds)))
        return tiles
    }

    var body: some View {
        let tiles = self.tiles
        HStack(spacing: 0) {
            ForEach(Array(tiles.enumerated()), id: \.offset) { index, tile in
                if index > 0 { Divider().frame(height: 30) }
                VStack(spacing: 2) {
                    Text(tile.1).font(.title3.monospacedDigit().weight(.medium))
                    Text(tile.0).font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.vertical, 10)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.secondary.opacity(0.06)))
    }
}

struct MessagesView: View {
    let messages: [ConversionResult.Message]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Notes").font(.headline).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                    if index > 0 { Divider() }
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        icon(message.kind)
                        Text(message.line.map { "Line \($0): " } ?? "") + Text(message.text)
                        Spacer(minLength: 0)
                    }
                    .textSelection(.enabled)
                    .padding(.vertical, 7)
                    .padding(.horizontal, 10)
                }
            }
            .background(RoundedRectangle(cornerRadius: 10).fill(Color.secondary.opacity(0.06)))
        }
    }

    @ViewBuilder
    private func icon(_ kind: ConversionResult.Message.Kind) -> some View {
        switch kind {
        case .error: Image(systemName: "xmark.octagon.fill").foregroundStyle(.red)
        case .warning: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        case .info: Image(systemName: "info.circle").foregroundStyle(.secondary)
        }
    }
}

// MARK: - Options

struct OptionsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage(Pref.fill) private var fill = FillMode.polygons.rawValue
    @AppStorage(Pref.tolerance) private var tolerance = 0.5
    @AppStorage(Pref.gradientSteps) private var gradientSteps = 24
    @AppStorage(Pref.precision) private var precision = 4.0
    @AppStorage(Pref.keepAxes) private var keepAxes = false
    @AppStorage(Pref.hideSeams) private var hideSeams = true
    @AppStorage(Pref.saveScript) private var saveScript = false
    @AppStorage(Pref.destination) private var destination = Destination.besideSVG.rawValue
    @AppStorage(Pref.folderPath) private var folderPath = ""
    @AppStorage(Pref.timeout) private var timeout = 30
    @AppStorage(Pref.autoConvert) private var autoConvert = true

    private var mode: FillMode { FillMode(rawValue: fill) ?? .polygons }

    var body: some View {
        Form {
            Section {
                Picker("Fill shapes with", selection: $fill) {
                    ForEach(FillMode.allCases) { Text($0.title).tag($0.rawValue) }
                }
                .pickerStyle(.radioGroup)
                Text(mode.detail).font(.caption).foregroundStyle(.secondary)
            } header: { Text("Fill") }

            Section {
                LabeledSlider(title: "Tolerance", value: $tolerance, range: 0.1...3, step: 0.1, unit: "px",
                              help: "How far curves may stray from the true curve, in screen pixels. Larger gives fewer edges and a lighter file.")
                Stepper(value: $gradientSteps, in: 1...64) {
                    LabeledContent("Gradient bands", value: "\(gradientSteps)")
                }
                Text("At most this many colour bands per gradient; 1 uses its average colour.")
                    .font(.caption).foregroundStyle(.secondary)
                if mode != .polygons {
                    LabeledSlider(title: "Precision", value: $precision, range: 0.5...20, step: 0.5, unit: "",
                                  help: "Arch's sampling grid is 20 ÷ precision px. Higher draws finer detail but redraws more slowly.")
                }
            } header: { Text("Detail") }

            Section {
                Toggle("Hide seams between shapes", isOn: $hideSeams)
                Toggle("Show Arch's axes and grid", isOn: $keepAxes)
            } header: { Text("Appearance") }

            Section {
                Picker("Save to", selection: $destination) {
                    Text("Same folder as the SVG").tag(Destination.besideSVG.rawValue)
                    Text(folderPath.isEmpty ? "Another folder…" : URL(fileURLWithPath: folderPath).lastPathComponent)
                        .tag(Destination.folder.rawValue)
                }
                .onChange(of: destination) { _, new in
                    if new == Destination.folder.rawValue && folderPath.isEmpty { model.chooseFolder() }
                    if folderPath.isEmpty { destination = Destination.besideSVG.rawValue }
                }
                if destination == Destination.folder.rawValue && !folderPath.isEmpty {
                    HStack {
                        Text(folderPath.abbreviatingHome).font(.caption).foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.head)
                        Spacer()
                        Button("Change…") { model.chooseFolder() }.controlSize(.small)
                    }
                }
                Toggle("Also save the scene script (.arch)", isOn: $saveScript)
                Toggle("Convert files as soon as they're added", isOn: $autoConvert)
                Picker("Time limit per step", selection: $timeout) {
                    Text("30 seconds").tag(30)
                    Text("1 minute").tag(60)
                    Text("2 minutes").tag(120)
                    Text("5 minutes").tag(300)
                }
            } header: { Text("Saving") } footer: {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Existing files are never replaced: a new name such as “drawing 2.txt” is used instead. Converting a file again replaces only what it saved before.")
                    Button("Restore Defaults") { restoreDefaults() }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
    }

    private func restoreDefaults() {
        for key in [Pref.fill, Pref.tolerance, Pref.gradientSteps, Pref.precision, Pref.keepAxes, Pref.hideSeams,
                    Pref.saveScript, Pref.destination, Pref.timeout, Pref.autoConvert] {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }
}

struct LabeledSlider: View {
    let title: String
    @Binding var value: Double
    let range: ClosedRange<Double>
    let step: Double
    let unit: String
    let help: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            LabeledContent(title, value: String(format: "%g", (value * 10).rounded() / 10) + (unit.isEmpty ? "" : " \(unit)"))
            Slider(value: $value, in: range, step: step)
                .labelsHidden()
            Text(help).font(.caption).foregroundStyle(.secondary)
        }
    }
}

extension String {
    var abbreviatingHome: String { (self as NSString).abbreviatingWithTildeInPath }
}
