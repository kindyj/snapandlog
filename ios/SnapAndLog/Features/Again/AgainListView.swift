import SnapLogCore
import SwiftUI

/// "Log a meal again": `viewAgainList` in public/app.js, with its words, pushed over the Log screen by its
/// Again. The person's latest meals (GET /api/meals/recent), newest first, each with its photo, its day
/// and foods, and its calories; a meal tapped opens "Log it again" on it (`AgainAmountView`) over this
/// screen, and Back from there comes back here with the search as it was.
///
/// - With more than five meals, or more than the list holds (`more`), a search narrows the list as it is
///   typed (`AgainList`): every word must be in the meal's name or a food's. When the list holds only the
///   latest 100, what is typed is asked of the server too, 300 ms after the last keystroke, and its answer
///   is used only while the field still holds what was asked. A meal tapped before the answer comes
///   leaves the answer unused, as the page's `!a.picked` does: the search is cancelled.
/// - The list loads as the screen opens, with "Loading…" until it comes; a failure is said in the
///   server's words with "Try again". The page loads it before it leaves the Log screen, and says a
///   failure there.
struct AgainListView: View {
    /// Opens "Log it again" on the meal picked, over this screen.
    let open: (AgainPick) -> Void

    @Environment(AppModel.self) private var model
    /// The meals and the search; nil until the list has loaded.
    @State private var list: AgainList?
    @State private var error: String?
    @State private var loading = false
    /// The search asked of the server, until its answer comes.
    @State private var searching: Task<Void, Never>?
    @FocusState private var searchFocused: Bool

    var body: some View {
        Page {
            Text(Again.listIntro)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let list {
                if list.offersSearch {
                    Card {
                        LabelledField(label: Again.findLabel) {
                            TextField(Again.findLabel, text: searchText, prompt: Theme.placeholder(Again.findPrompt))
                                .textInputAutocapitalization(.never)
                                .submitLabel(.search)
                                .accessibilityLabel(Again.findLabel)
                                .accessibilityIdentifier("again-search")
                                .focused($searchFocused)
                        }
                    }
                }
                let shown = list.shown
                if shown.isEmpty {
                    Text(list.emptyLine)
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("again-empty")
                } else {
                    if let partial = list.partialLine {
                        Text(partial)
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    ForEach(shown) { meal in
                        AgainMealCard(meal: meal) { pick(meal) }
                    }
                }
            } else if let error {
                ErrorLine(error)
                WideButton("Try again") { Task { await load() } }
            } else {
                Text("Loading…")
                    .foregroundStyle(Theme.muted)
            }
        }
        .navigationTitle(Again.listTitle)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { searchFocused = false }
            }
        }
        // Once: Back from "Log it again" finds the list as it was left.
        .task {
            if list == nil { await load() }
        }
    }

    /// The search field: what is typed, kept to 100 UTF-16 units (`maxlength="100"`). Each change is a
    /// keystroke (`oninput`): the list narrows at once, and the server is asked 300 ms later when the list
    /// does not hold every meal.
    private var searchText: Binding<String> {
        Binding(get: { list?.q ?? "" }, set: { typed in
            let text = AgainList.limited(typed)
            guard var next = list, !JS.identical(text, next.q) else { return }
            let path = next.type(text)
            list = next
            searching?.cancel()
            searching = nil
            guard let path else { return }
            searching = Task { await search(path, for: text) }
        })
    }

    /// GET /api/meals/recent, as the screen opens or on "Try again". An answer that comes after the screen
    /// has gone is dropped by SwiftUI's cancelling the task.
    private func load() async {
        guard !loading else { return }
        loading = true
        error = nil
        defer { loading = false }
        do {
            let answer = try await model.api.recentMeals(Again.recentPath)
            list = AgainList(answer)
        } catch {
            self.error = APIError.message(for: error)
        }
    }

    /// The search for `text`, 300 ms after it was typed. Its answer, or its failure, is used only while
    /// the field still holds `text` (`AgainList.answered`, `searchFailed`); one cancelled (a keystroke
    /// since, or a meal tapped) is not used at all.
    private func search(_ path: String, for text: String) async {
        do {
            try await Task.sleep(for: .milliseconds(300))
            let answer = try await model.api.recentMeals(path)
            guard !Task.isCancelled else { return }
            list?.answered(text, answer)
        } catch {
            guard !Task.isCancelled else { return }
            list?.searchFailed(text)
        }
    }

    /// A meal tapped (`pickAgain`): "Log it again" on it. A search not yet answered is no longer wanted.
    private func pick(_ meal: Meal) {
        searchFocused = false
        searching?.cancel()
        searching = nil
        open(AgainPick(meal))
    }
}

/// A meal in the list: `.card.meal` in public/app.js's `viewAgainList`. Its photo (`MealThumb`, a plain
/// tile when it has none), its title, its day and foods on one line ("Yesterday · Rice, Beans"), and its
/// calories, as the page writes them (no grouping).
private struct AgainMealCard: View {
    let meal: Meal
    let tapped: () -> Void

    var body: some View {
        Button(action: tapped) {
            Card {
                HStack(spacing: 12) {
                    MealThumb(path: Photo.thumbURL(id: meal.id, thumbV: meal.thumbV))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(meal.title)
                            .fontWeight(.semibold)
                            .foregroundStyle(Theme.ink)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        Text("\(DayName.of(meal.day, today: Days.localDay(Date()))) · \(meal.items.map(\.name).joined(separator: ", "))")
                            .font(.subheadline)
                            .foregroundStyle(Theme.muted)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Text(JS.string(Numbers.round(meal.calories)))
                        .font(.title2.bold())
                        .foregroundStyle(Theme.ink)
                        .fixedSize()
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("again-meal-\(meal.id)")
    }
}
