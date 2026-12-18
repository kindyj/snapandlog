import SnapLogCore
import SwiftUI
import UIKit
import Vision
import VisionKit

/// The codes in view now, written by the scanner (or, in a Debug build's UI tests, `ScanStandIn`) and
/// read by the scan screen's loop every 250 ms. A plain class, not observed, so the scanner's many
/// updates a second draw nothing.
final class ScanFeed {
    var codes: [BarcodeScan.Code] = []
}

/// VisionKit's scanner (`DataScannerViewController`) for SwiftUI, reading the codes `BarcodeScan.Symbology`
/// names into `feed`. It starts once it is made and stops when SwiftUI takes it away; `onStart` says it is
/// looking, and `onProblem` that it would not start or stopped.
///
/// What was read of Apple's VisionKit documentation (2026-12-09), on which this relies:
/// - `init(recognizedDataTypes:qualityLevel:recognizesMultipleItems:isHighFrameRateTrackingEnabled:
///   isPinchToZoomEnabled:isGuidanceEnabled:isHighlightingEnabled:)`; with `recognizesMultipleItems` false
///   the scanner finds only the item nearest its point of interest, so it is true here: the screen chooses
///   among the codes in view, a grocery barcode first, as the page does.
/// - `startScanning()` throws; `stopScanning()` removes every item.
/// - The delegate's `didAdd`, `didUpdate` and `didRemove` each hand over `allItems`, everything recognized
///   now; `becameUnavailableWithError` says the scanner stopped. All are on the main actor.
/// - A `RecognizedItem` is `.barcode(RecognizedItem.Barcode)` or `.text`; a barcode has
///   `payloadStringValue: String?` and `observation: VNBarcodeObservation`, whose `symbology` says which
///   kind it is.
/// - Guidance (the scanner's own hints) and highlighting are off: the line under the camera says what to
///   do, in the page's words.
struct BarcodeScanner: UIViewControllerRepresentable {
    let feed: ScanFeed
    let onStart: () -> Void
    let onProblem: (BarcodeScan.CameraProblem) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: BarcodeScan.Symbology.allCases.map { $0.vision })],
            qualityLevel: .balanced,
            recognizesMultipleItems: true,
            isHighFrameRateTrackingEnabled: true,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: false,
            isHighlightingEnabled: false
        )
        scanner.delegate = context.coordinator
        let coordinator = context.coordinator
        // Started on the next turn of the main actor, once SwiftUI has put it on screen; not at all if
        // SwiftUI took it away first.
        Task {
            guard !coordinator.dismantled else { return }
            do {
                try scanner.startScanning()
                coordinator.parent.onStart()
            } catch {
                coordinator.parent.onProblem(.wouldNotStart)
            }
        }
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        context.coordinator.parent = self
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        coordinator.dismantled = true
        scanner.stopScanning()
        coordinator.parent.feed.codes = []
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var parent: BarcodeScanner
        /// SwiftUI has taken the scanner away.
        var dismantled = false

        init(_ parent: BarcodeScanner) {
            self.parent = parent
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            see(allItems)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            see(allItems)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didRemove removedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            see(allItems)
        }

        func dataScanner(_ dataScanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            guard !dismantled else { return }
            parent.feed.codes = []
            parent.onProblem(.stopped)
        }

        private func see(_ items: [RecognizedItem]) {
            guard !dismantled else { return }
            parent.feed.codes = items.compactMap { item in
                guard case .barcode(let barcode) = item else { return nil }
                return BarcodeScan.Code(BarcodeScan.Symbology(barcode.observation.symbology), barcode.payloadStringValue)
            }
        }
    }
}

extension BarcodeScan.Symbology {
    /// Vision's constant for this symbology. A switch, so a name Vision does not have does not compile.
    nonisolated var vision: VNBarcodeSymbology {
        switch self {
        case .ean13: .ean13
        case .ean8: .ean8
        case .upce: .upce
        case .qr: .qr
        case .microQR: .microQR
        case .dataMatrix: .dataMatrix
        case .gs1DataBar: .gs1DataBar
        case .gs1DataBarExpanded: .gs1DataBarExpanded
        case .gs1DataBarLimited: .gs1DataBarLimited
        case .itf14: .itf14
        }
    }

    /// The symbology for Vision's constant, or nil for one the app did not ask for.
    nonisolated init?(_ vision: VNBarcodeSymbology) {
        guard let found = Self.allCases.first(where: { $0.vision == vision }) else { return nil }
        self = found
    }
}

/// Whether this device can scan at all, before the camera is asked for.
enum BarcodeCamera {
    /// Why the camera cannot read codes here whatever the person does, or nil when it can: no camera (the
    /// simulator; `UIImagePickerController`'s camera, as `PhotoCamera.isAvailable`), or a camera VisionKit
    /// cannot scan with (`DataScannerViewController.isSupported`: Apple says it needs the A12 Bionic chip
    /// or later, and is false in visionOS). Every iPhone that runs iOS 26 has an A13 or later (Apple's "How
    /// to download iOS 26" lists iPhone 11 and iPhone SE, 2nd generation, as the oldest; read 2026-12-09),
    /// so on an iPhone only the simulator has a problem here.
    static var deviceProblem: BarcodeScan.CameraProblem? {
        if !PhotoCamera.isAvailable { return .noCamera }
        if !DataScannerViewController.isSupported { return .cannotScan }
        return nil
    }

    /// `DataScannerViewController.isAvailable`: the person lets the app use the camera, and nothing (Screen
    /// Time, a profile) restricts it.
    static var isAvailable: Bool { DataScannerViewController.isAvailable }
}
