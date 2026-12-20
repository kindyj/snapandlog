import SnapLogCore

extension APIClient {
    /// POST /api/foods/label (`read` in `viewLabel`): the AI's read of the label's photo, and of the front's
    /// when there is one. An AI call: it waits as long as an estimate does, is held to the account's daily cap
    /// and allowance, and the account is asked for again after it. Refused in the server's words: 413 for a
    /// photo too large, 429 past a cap, 503 when the AI is not answering. The form is saved with
    /// `saveProductNumbers` when there is a barcode.
    func readLabel(_ body: LabelRequest) async throws -> LabelAnswer {
        try await send(.post(LabelRequest.path, json: body), as: LabelAnswer.self)
    }
}
