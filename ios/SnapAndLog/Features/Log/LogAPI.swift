import SnapLogCore

extension APIClient {
    /// POST /api/analyze (`sendToAi` in public/app.js): the AI's estimate of a photo, words, or both. It
    /// waits as long as an AI call does (`APIRequest.aiTimeout`), and once it is answered, refused or not,
    /// the client's `.aiUseAnswered` event has AppModel ask for /api/me again, as the page does.
    func estimate(_ body: EstimateRequest) async throws -> EstimateAnswer {
        try await send(.post("/api/analyze", json: body), as: EstimateAnswer.self)
    }
}
