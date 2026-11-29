import SwiftUI
import AppKit
import UniformTypeIdentifiers

@main
struct SVGToArchApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var model = AppModel.shared

    var body: some Scene {
        Window("SVG to Arch", id: "main") {
            ContentView()
                .environment(model)
                .frame(minWidth: 760, minHeight: 480)
        }
        .defaultSize(width: 1080, height: 680)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Add SVG Files…") { model.chooseFiles() }
                    .keyboardShortcut("o")
            }
            CommandMenu("Convert") {
                Button("Convert") { model.convertPending() }
                    .keyboardShortcut("r")
                    .disabled(!model.hasPending)
                Button("Convert Selection Again") { model.reconvertSelection() }
                    .keyboardShortcut("r", modifiers: [.command, .shift])
                    .disabled(model.selectedItem == nil || model.selectedItem?.isBusy == true)
                Button("Stop") { model.stop() }
                    .keyboardShortcut(".")
                    .disabled(!model.isRunning)
                Divider()
                Button("Show Save File in Finder") { model.revealSelection() }
                    .keyboardShortcut("r", modifiers: [.command, .option])
                    .disabled(model.selectedItem?.outputURL == nil)
                Button("Remove Finished Files") { model.removeFinished() }
                    .disabled(!model.items.contains { $0.isFinished })
            }
            CommandGroup(replacing: .help) {
                Button("SVG to Arch Help") { NSWorkspace.shared.open(helpURL) }
            }
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    // Files dropped on the Dock icon or opened with "Open With".
    func application(_ application: NSApplication, open urls: [URL]) {
        Task { @MainActor in AppModel.shared.add(urls) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        MainActor.assumeIsolated {
            AppModel.shared.stop(waitForExit: true)
            AppModel.shared.cleanUp()
        }
    }
}
