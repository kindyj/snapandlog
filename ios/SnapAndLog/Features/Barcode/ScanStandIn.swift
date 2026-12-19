#if DEBUG
import Foundation
import SnapLogCore
import SwiftUI

/// A stand-in for the camera in the UI tests, since the simulator has none. Debug builds only: the whole
/// file is inside `#if DEBUG`, so a Release build has none of it.
///
/// `SNAPLOG_TEST_SCAN` is a JSON array of frames, each an array of codes `[symbology, text]`, the symbology
/// named as `BarcodeScan.Symbology` names it ("ean13", "qr", "itf14"...). With it set, the scan screen
/// takes the camera to be there and allowed, and when it starts, each frame is in view for `hold`, one
/// after the other; after the last, nothing is. The screen's own loop reads them, as it reads the scanner.
/// For example `[[["qr","https://example.com/menu"]],[["ean13","0051500255162"]]]`.
///
/// It may instead be an array of plays, each an array of frames: the Nth start of the camera on a scan
/// screen plays the Nth, and the last repeats. A plain array of frames is one play, which every start
/// plays from its first frame. A test that does something slow while the camera is on, such as typing,
/// gives that start a play with nothing it would look up, rather than racing the frames' clock.
nonisolated enum ScanStandIn {
    static let setting = "SNAPLOG_TEST_SCAN"
    static let hold: Duration = .seconds(2)

    /// The plays, read once, or nil when the setting is not given or cannot be read.
    static let plays: [[[BarcodeScan.Code]]]? = {
        guard let text = ProcessInfo.processInfo.environment[ScanStandIn.setting] else { return nil }
        let data = Data(text.utf8)
        let decoder = JSONDecoder()
        // The two forms differ in depth, so a value reads as at most one of them.
        let plays: [[[[String]]]]
        if let frames = try? decoder.decode([[[String]]].self, from: data) {
            plays = [frames]
        } else if let list = try? decoder.decode([[[[String]]]].self, from: data), !list.isEmpty {
            plays = list
        } else {
            return nil
        }
        return plays.map { frames in
            frames.map { frame in
                frame.map { code in
                    BarcodeScan.Code(BarcodeScan.Symbology(rawValue: code.first ?? ""), code.count > 1 ? code[1] : nil)
                }
            }
        }
    }()

    /// The frames for the `start`th start of the camera on a scan screen, counted from 1, or nil when the
    /// stand-in is not on.
    static func frames(forStart start: Int) -> [[BarcodeScan.Code]]? {
        guard let plays else { return nil }
        return plays[min(max(start, 1), plays.count) - 1]
    }
}

/// The scan box's picture while the stand-in plays its frames into `feed`.
struct StandInCamera: View {
    let frames: [[BarcodeScan.Code]]
    let feed: ScanFeed
    let onStart: () -> Void

    var body: some View {
        Text("Test camera")
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .task {
                onStart()
                for frame in frames {
                    guard !Task.isCancelled else { return }
                    feed.codes = frame
                    try? await Task.sleep(for: ScanStandIn.hold)
                }
                guard !Task.isCancelled else { return }
                feed.codes = []
            }
    }
}
#endif
