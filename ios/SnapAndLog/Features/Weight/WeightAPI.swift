import SnapLogCore

extension APIClient {
    /// GET /api/weights?today=<day> (`loadWeights` in public/app.js): the weigh-ins, how many there are,
    /// and the summary for `today`, the phone's local date (`Days.localDay`).
    func weights(today: String) async throws -> WeightsAnswer {
        try await send(.get("/api/weights?today=\(today)"), as: WeightsAnswer.self)
    }

    /// PUT /api/weights/<day> with `{ weight_lb }` (`save` in `logRow`): a new day, or a day already
    /// logged changed. The answer, the day and weight as saved, says nothing the screen needs: it loads
    /// the log again, as the page does.
    func saveWeighIn(day: String, weightLb: Double) async throws {
        try await send(.put("/api/weights/\(day)", json: WeighInBody(weightLb: weightLb)))
    }

    /// DELETE /api/weights/<day> (Delete in `weighInLog`). The answer, `{ ok: true }`, says nothing more.
    func deleteWeighIn(day: String) async throws {
        try await send(.delete("/api/weights/\(day)"))
    }

    /// POST /api/special-dates, or PUT /api/special-dates/<id> for a date being changed, with `{ name,
    /// day, yearly }` (`save` in `dateFormView`). The answer, the date as saved, says nothing the editor
    /// needs: it loads the log again, as the page does.
    func saveSpecialDate(id: Int?, _ body: SpecialDateBody) async throws {
        if let id {
            try await send(.put("/api/special-dates/\(id)", json: body))
        } else {
            try await send(.post("/api/special-dates", json: body))
        }
    }

    /// DELETE /api/special-dates/<id> (Remove in `dateEntry`).
    func removeSpecialDate(id: Int) async throws {
        try await send(.delete("/api/special-dates/\(id)"))
    }

    /// PUT /api/waist or PUT /api/shirt (`save` in `sizeEntry`). The answer, the account, says nothing
    /// the editor needs.
    func saveSize(_ kind: SizeKind, _ body: SizeBody) async throws {
        try await send(.put(kind.path, json: body))
    }

    /// DELETE /api/waist or DELETE /api/shirt (Remove in `sizeEntry`).
    func removeSize(_ kind: SizeKind) async throws {
        try await send(.delete(kind.path))
    }
}
