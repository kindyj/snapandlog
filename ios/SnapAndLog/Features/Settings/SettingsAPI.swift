import SnapLogCore

extension APIClient {
    /// PUT /api/me/name (#336): changes the account's name, and gives the account as it is now.
    func rename(_ body: AccountRenameBody) async throws -> User {
        try await send(.put("/api/me/name", json: body), as: UserAnswer.self).user
    }

    /// PUT /api/me/email (`EmailCard`): adds or changes the address the password is reset through, and
    /// gives the account as it is now, the address unconfirmed. Its link is emailed.
    func saveEmail(_ body: EmailChangeBody) async throws -> User {
        try await send(.put("/api/me/email", json: body), as: UserAnswer.self).user
    }

    /// DELETE /api/me/email (`EmailCard`): removes the address.
    func removeEmail(_ body: EmailRemoveBody) async throws -> User {
        try await send(.delete("/api/me/email", json: body), as: UserAnswer.self).user
    }

    /// POST /api/me/email/resend (`EmailCard`): emails the link for the unconfirmed address again.
    func resendEmailLink() async throws {
        try await send(.post("/api/me/email/resend"))
    }

    /// PUT /api/me (`GoalCard`): the fixed calorie goal. A plan still on stays on (`plan_start_day` in the
    /// answer) until DELETE /api/plan.
    func saveCalorieGoal(_ body: CalorieGoalBody) async throws -> User {
        try await send(.put("/api/me", json: body), as: UserAnswer.self).user
    }

    /// PUT /api/plan (`GoalCard`): the calculated plan, made or changed.
    func savePlan(_ body: PlanBody) async throws -> User {
        try await send(.put("/api/plan", json: body), as: UserAnswer.self).user
    }

    /// DELETE /api/plan (`GoalCard`): ends the plan, so the fixed goal counts again. The plan's answers
    /// are kept, to fill the form if one is made again.
    func endPlan() async throws -> User {
        try await send(.delete("/api/plan"), as: UserAnswer.self).user
    }

    /// PUT /api/protein-goal (`ProteinGoalCard`): the account's own protein goal, or null for the default.
    func saveProteinGoal(_ body: ProteinGoalBody) async throws -> User {
        try await send(.put("/api/protein-goal", json: body), as: UserAnswer.self).user
    }

    /// GET /api/usage (`AIUseCard`): the account's AI estimates this month and what they cost.
    func usage() async throws -> AIUsage {
        try await send(.get("/api/usage"), as: AIUsage.self)
    }

    /// POST /api/feedback (`FeedbackCard`): a message for the people who run the app. 201 `{ ok: true }`.
    func sendFeedback(_ body: FeedbackBody) async throws {
        try await send(.post("/api/feedback", json: body))
    }
}
