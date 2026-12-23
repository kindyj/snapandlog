import SnapLogCore

extension APIClient {
    /// GET /api/days/<day>: the day's meals and goals (`loadDay` in public/app.js). `day` is a phone's
    /// local date, "YYYY-MM-DD" (`Days.localDay`).
    func day(_ day: String) async throws -> DayAnswer {
        try await send(.get("/api/days/\(day)"), as: DayAnswer.self)
    }

    /// POST /api/me/ai-notice: the person closed the server's message about their AI uses (`ai.notice`), so it
    /// is not sent again. Gives the account as it is now.
    func closeAINotice() async throws -> User {
        try await send(.post("/api/me/ai-notice"), as: UserAnswer.self).user
    }
}
