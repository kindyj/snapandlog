import SnapLogCore
import SwiftUI

@main
struct SnapAndLogApp: App {
    /// The one model above every screen, with the client the whole app uses (docs/ios.md, "The app's
    /// frame").
    @State private var model = AppModel(api: .live())

    /// Dark, whatever the phone is set to, until Light is chosen in Settings (`AppearanceCard`).
    @AppStorage(Appearance.key) private var appearance = Appearance.standard

    // Temporary: a flash made on purpose, to show the recording catches one.
    private static let flashMs = Int(ProcessInfo.processInfo.environment["SNAPLOG_TEST_FLASH_MS"] ?? "") ?? 0
    @State private var flash = Self.flashMs > 0

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(\.photoLoader, model.photos)
                .tint(Theme.brand)
                // On the root, so it holds for the whole window: sheets, alerts and the system's own screens.
                .preferredColorScheme(appearance == .light || flash ? .light : .dark)
                .task {
                    guard flash else { return }
                    try? await Task.sleep(for: .milliseconds(Self.flashMs))
                    flash = false
                }
        }
    }
}
