import AVFoundation
import PhotosUI
import SnapLogCore
import SwiftUI
import UIKit

/// The way to a photo for the AI: the page's `pickPhoto` and `addPhoto` in public/app.js (and for a
/// label, `addLabelPhoto`, which keeps only the AI's copy). It is one button, drawn by whoever uses it
/// (the Log screen's "Take or choose a photo" target, "Change photo" under a photo, and the label
/// screen's "Add a photo"), as the page's are. Pressed, it asks "Take a photo" or "Choose a photo", as
/// Safari does for the page's file input; on a phone with no camera it opens the library at once. Hands
/// back the photo made ready by `PhotoShrink`, or what to tell the person.
///
/// - Choosing uses the system's photo picker, which runs outside the app and gives it only the photo
///   picked, so the app asks for no access to the library and needs no photo-library purpose string.
/// - Taking uses the system camera. Its purpose string is `NSCameraUsageDescription` in ios/project.yml.
///   If the person has turned the camera off for the app, they are told, and choosing still works.
/// - While a photo is made ready the button waits and "Preparing the photo…" shows, as on the page.
/// - In a Debug build launched with `SNAPLOG_TEST_PHOTO=1`, the question is asked though the simulator
///   has no camera, so the UI tests see what a phone shows; "Choose a photo" then hands back
///   `PhotoTestImage` at once, and "Take a photo" does nothing. With `SNAPLOG_TEST_PHOTO=fail` both fail:
///   "Choose a photo" on a file that is no photo, and "Take a photo" as when the camera is turned off.
///
/// Two buttons side by side, "Choose a photo" and "Take a photo", were tried first and did not fit a
/// phone set to larger text (2026-12-08): the words broke letter by letter, then were cut short.
struct PhotoPicker<Content: View>: View {
    /// Called on the main actor once for each photo picked or taken: the photo, or why not.
    private let onPhoto: (Result<ShrunkPhoto, PhotoProblem>) -> Void
    private let label: Content
    /// The button's accessibility identifier, for the UI tests: "photo-pick" unless a screen with more
    /// than one names each.
    private let id: String

    @State private var asking = false
    @State private var showingLibrary = false
    @State private var chosen: PhotosPickerItem?
    @State private var showingCamera = false
    @State private var preparing = false

    init(id: String = "photo-pick", onPhoto: @escaping (Result<ShrunkPhoto, PhotoProblem>) -> Void, @ViewBuilder label: () -> Content) {
        self.id = id
        self.onPhoto = onPhoto
        self.label = label()
    }

    var body: some View {
        VStack(spacing: 12) {
            Button {
                if PhotoCamera.isAvailable || asksForTests {
                    asking = true
                } else {
                    openLibrary()
                }
            } label: {
                label
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(id)
            .confirmationDialog("Take or choose a photo", isPresented: $asking) {
                Button("Take a photo") { openCamera() }
                Button("Choose a photo") { openLibrary() }
            }
            if preparing {
                ProgressView("Preparing the photo…")
            }
        }
        .disabled(preparing)
        // `.current`: the photo as it is kept, HEIC or JPEG, without the picker converting it first.
        .photosPicker(isPresented: $showingLibrary, selection: $chosen, matching: .images, preferredItemEncoding: .current)
        .onChange(of: chosen) { _, item in
            guard let item else { return }
            chosen = nil
            prepare { try await photoFromLibrary(item) }
        }
        .fullScreenCover(isPresented: $showingCamera) {
            PhotoCamera { taken in
                showingCamera = false
                if let taken {
                    prepare { try await PhotoShrink.shrink(taken: taken) }
                }
            }
            .ignoresSafeArea()
        }
    }

    private var asksForTests: Bool {
        #if DEBUG
        PhotoTestImage.isOn
        #else
        false
        #endif
    }

    private func openLibrary() {
        #if DEBUG
        if PhotoTestImage.isOn {
            prepare { try await PhotoShrink.shrink(PhotoTestImage.chosen()) }
            return
        }
        #endif
        showingLibrary = true
    }

    private func openCamera() {
        #if DEBUG
        if PhotoTestImage.fails {
            onPhoto(.failure(photoCameraOff))
            return
        }
        #endif
        guard PhotoCamera.isAvailable else { return }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            showingCamera = true
        case .notDetermined:
            // The system asks the person, with the purpose string, the first time only.
            Task {
                if await AVCaptureDevice.requestAccess(for: .video) {
                    showingCamera = true
                } else {
                    onPhoto(.failure(photoCameraOff))
                }
            }
        default: // denied, or restricted by Screen Time or a profile
            onPhoto(.failure(photoCameraOff))
        }
    }

    private func prepare(_ work: @escaping @Sendable () async throws -> ShrunkPhoto) {
        preparing = true
        Task {
            let outcome: Result<ShrunkPhoto, PhotoProblem>
            do {
                outcome = .success(try await work())
            } catch let problem as PhotoProblem {
                outcome = .failure(problem)
            } catch {
                outcome = .failure(.cannotOpen)
            }
            preparing = false
            onPhoto(outcome)
        }
    }
}

/// What the person is told when the camera is turned off for the app in Settings.
let photoCameraOff = PhotoProblem(
    "The camera is turned off for Snap and Log. Turn it on in Settings, under Privacy & Security, Camera, or choose a photo instead."
)

/// The library's photo as a file, then made ready. A photo the picker cannot hand over (one still in
/// iCloud with no connection, say) is one the phone could not open.
private nonisolated func photoFromLibrary(_ item: PhotosPickerItem) async throws -> ShrunkPhoto {
    guard let file = try await item.loadTransferable(type: Data.self) else { throw PhotoProblem.cannotOpen }
    return try await PhotoShrink.shrink(file)
}

/// The system camera (`UIImagePickerController`) for SwiftUI. Shown only where `isAvailable`: the
/// simulator has no camera.
struct PhotoCamera: UIViewControllerRepresentable {
    static var isAvailable: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }

    /// The photo taken, or nil when the person cancelled.
    let onDone: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onDone: (UIImage?) -> Void

        init(onDone: @escaping (UIImage?) -> Void) {
            self.onDone = onDone
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onDone(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onDone(nil)
        }
    }
}
