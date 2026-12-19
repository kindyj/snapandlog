import SnapLogCore

extension APIClient {
    /// PUT /api/me/name (#336): changes the account's name, and gives the account as it is now.
    func rename(_ body: AccountRenameBody) async throws -> User {
        try await send(.put("/api/me/name", json: body), as: UserAnswer.self).user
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
}
