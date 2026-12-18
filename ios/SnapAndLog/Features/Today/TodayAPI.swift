import SnapLogCore

extension APIClient {
    /// GET /api/days/<day>: the day's meals and goals (`loadDay` in public/app.js). `day` is a phone's
    /// local date, "YYYY-MM-DD" (`Days.localDay`).
    func day(_ day: String) async throws -> DayAnswer {
        try await send(.get("/api/days/\(day)"), as: DayAnswer.self)
    }
}
