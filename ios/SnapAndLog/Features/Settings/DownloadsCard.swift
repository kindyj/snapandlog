import SnapLogCore
import SwiftUI
import UIKit

/// Settings' "Your data" card (#31, C9): "Download my data" and "Download my photos" of `viewSettings` in
/// public/app.js, with their words (`AccountDownload`). What a browser does for the page, the card does: it
/// shows the download under way, with a way to stop it, and hands the file to the share sheet, which has
/// "Save to Files".
///
/// The downloads are the model's (`AccountDownloads`), so one goes on while another tab is shown. The share
/// sheet opens by itself only while Settings is shown and it is not open for the other file; otherwise, and
/// after the sheet is closed with nothing saved, the card keeps the file with a button for it, since a photos
/// download made again is one of the day's three.
struct DownloadsCard: View {
    @Environment(AppModel.self) private var model
    /// The tab shown.
    @Binding private var tab: AppTab
    @State private var sharing: SharedFile?

    init(tab: Binding<AppTab>) {
        _tab = tab
    }

    var body: some View {
        let downloads = model.downloads
        Card {
            Text(AccountDownload.title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.ink)
            ForEach(AccountDownload.allCases, id: \.self) { download in
                WideButton(download.button) { start(download) }
                    .disabled(downloads.running != nil)
                Text(download.note)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if downloads.running == download {
                    HStack(spacing: 10) {
                        ProgressView()
                            .tint(Theme.brand)
                        Text(download.underWay)
                            .foregroundStyle(Theme.ink)
                    }
                    if let note = download.stopNote {
                        Text(note)
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    WideButton(AccountDownload.stop) { downloads.stop() }
                } else if let file = downloads.ready[download] {
                    WideButton(download.save) { sharing = SharedFile(download: download, file: file) }
                }
            }
            if let failure = downloads.failure {
                ErrorLine(failure)
            }
        }
        .sheet(item: $sharing) { shared in
            ShareSheet(file: shared.file) { completed in
                sharing = nil
                if completed { downloads.finished(shared.download) }
            }
            .presentationDetents([.medium, .large])
            .ignoresSafeArea()
        }
    }

    private func start(_ download: AccountDownload) {
        let downloads = model.downloads
        Task {
            let file = await withTimeInTheBackground(download.button) {
                await downloads.fetch(download)
            }
            if let file, tab == .settings, sharing == nil {
                sharing = SharedFile(download: download, file: file)
            }
        }
    }
}

/// One opening of the share sheet: its id is new each time, so asking again always opens it.
private struct SharedFile: Identifiable {
    let id = UUID()
    let download: AccountDownload
    let file: URL
}

/// The system's share sheet for a file, with "Save to Files" among its actions.
private struct ShareSheet: UIViewControllerRepresentable {
    let file: URL
    /// Called once, when the sheet is done: true when something was done with the file, false when the
    /// sheet was closed.
    let onDone: (Bool) -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // The file is removed once the sheet is done, and Apple does not say that a file on the clipboard
        // outlives the one it was copied from.
        sheet.excludedActivityTypes = [.copyToPasteboard]
        sheet.completionWithItemsHandler = { _, completed, _, _ in onDone(completed) }
        return sheet
    }

    func updateUIViewController(_ sheet: UIActivityViewController, context: Context) {}
}
