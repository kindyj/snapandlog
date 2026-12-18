import SwiftUI

@main
struct SnapAndLogApp: App {
    /// The one model above every screen, with the client the whole app uses (docs/ios.md, "The app's
    /// frame").
    @State private var model = AppModel(api: .live())

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(\.photoLoader, model.photos)
                .tint(Theme.brand)
                // Dark by default, as the website is. A light choice can be added in Settings later.
                .preferredColorScheme(.dark)
        }
    }
}
