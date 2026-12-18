import SwiftUI
import UIKit

/// A meal's photo in a list, as the page's `<img src=thumbUrl(m)>` (`.meal img` in public/style.css):
/// square, 64 points by default, rounded by 10 and filled. A plain tile while it loads, when the meal has
/// no photo, and when the photo cannot be fetched. Hidden from VoiceOver, as the page's `alt=""` is: the
/// meal's title beside it says what it is.
struct MealThumb: View {
    /// The meal's `Photo.thumbURL(id:thumbV:)`; nil when it has no photo.
    let path: String?
    var size: CGFloat = 64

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
            .frame(width: size, height: size)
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
