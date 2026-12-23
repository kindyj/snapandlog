import SwiftUI
import UIKit

/// A meal's photo in a list, as the page's `<img src=thumbUrl(m)>` (`.meal img` in public/style.css):
/// square, 64 points, rounded by 10 and filled. A plain tile while it loads, when the meal has
/// no photo, and when the photo cannot be fetched. Hidden from VoiceOver, as the page's `alt=""` is: the
/// meal's title beside it says what it is.
struct MealThumb: View {
    /// The meal's `Photo.thumbURL(id:thumbV:)`; nil when it has no photo.
    let path: String?

    @Environment(\.photoLoader) private var loader
    @State private var picture: UIImage?

    var body: some View {
        RoundedRectangle(cornerRadius: 10)
            .fill(.quaternary)
            .overlay {
                if let picture {
                    Image(uiImage: picture)
                        .resizable()
                        .scaledToFill()
                }
            }
            .frame(width: 64, height: 64)
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .accessibilityHidden(true)
            .task(id: path) { await load() }
    }

    private func load() async {
        picture = nil
        guard let path, let loader, let data = try? await loader.photo(at: path) else { return }
        // Decoded off the main actor, so a list of photos scrolls without waiting for them.
        picture = await UIImage(data: data)?.byPreparingForDisplay()
    }
}

/// The meal's photo in the editor, whole and never cropped (`.preview` in public/style.css: the width of
/// the page, up to a height it is fitted in). 320 points, as on the Log screen, leave the fields under it
/// in reach above the totals pinned at the foot.
struct WholeMealPhoto: View {
    let picture: UIImage

    var body: some View {
        Image(uiImage: picture)
            .resizable()
            .scaledToFit()
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .frame(maxWidth: .infinity, maxHeight: 320)
            .accessibilityLabel("Photo of the meal")
            .accessibilityIdentifier("meal-photo")
    }
}

/// A saved meal's photo, fetched as `MealThumb` fetches it and shown whole. A plain tile while it loads,
/// and when it cannot be fetched.
struct SavedMealPhoto: View {
    /// The meal's `Photo.thumbURL(id:thumbV:)`, which stays the same while this is on screen.
    let path: String

    @Environment(\.photoLoader) private var loader
    @State private var picture: UIImage?

    var body: some View {
        // A stack, so the task belongs to the whole and does not start again when the photo takes the
        // tile's place.
        VStack {
            if let picture {
                WholeMealPhoto(picture: picture)
            } else {
                RoundedRectangle(cornerRadius: 12)
                    .fill(.quaternary)
                    .frame(height: 120)
                    .accessibilityHidden(true)
            }
        }
        .task {
            guard picture == nil, let loader, let data = try? await loader.photo(at: path) else { return }
            picture = await UIImage(data: data)?.byPreparingForDisplay()
        }
    }
}
