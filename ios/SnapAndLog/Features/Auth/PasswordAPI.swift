import SnapLogCore

extension APIClient {
    /// POST /api/password/forgot ("Forgot password?", #31 A1): asks for a link to choose a new password,
    /// sent only if the address is confirmed on an account. The answer is the same either way. Refused
    /// with 400 for an address that is not one, 429 when the network has asked for many emails this
    /// hour, and 503 on a server that sends no email.
    func forgotPassword(_ body: ForgotPasswordBody) async throws {
        try await send(.post("/api/password/forgot", json: body))
    }
}
