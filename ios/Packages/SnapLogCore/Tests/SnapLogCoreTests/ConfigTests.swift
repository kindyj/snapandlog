import Foundation
import SnapLogCore
import Testing

// GET /api/config as the server sends it, in each of its three sign-up modes (ServerAnswers).

private func config(_ text: String) throws -> Config {
    try JSONDecoder().decode(Config.self, from: Data(text.utf8))
}

@Test func theConfigSaysTheSignUpModeAndTheConsentToShow() throws {
    let invite = try config(ServerAnswers.config)
    #expect(invite.signup == .invite)
    #expect(invite.mail)
    #expect(!invite.google)
    #expect(invite.consent.version == "2026-12-06")
    #expect(invite.consent.text.hasPrefix("I agree that Snap and Log collects and keeps my health data"))

    let open = try config(ServerAnswers.configOpen)
    #expect(open.signup == .open)
    #expect(!open.mail)

    #expect(try config(ServerAnswers.configClosed).signup == .closed)
}

// ---- not from the server's answers: an older server, and what an older app must still read

@Test func anOlderServersConfigHasNeitherAppleNorTheAppsGoogle() throws {
    #expect(ServerAnswers.configFromAnOlderServer != ServerAnswers.config)
    let older = try config(ServerAnswers.configFromAnOlderServer)
    #expect(!older.googleApp)
    #expect(!older.apple)
    #expect(older.signup == .invite)
}

@Test func aSignUpModeAddedLaterIsKeptNotRefused() throws {
    let later = try config(ServerAnswers.config.replacingOccurrences(of: #""signup":"invite""#, with: #""signup":"waitlist""#))
    #expect(later.signup.rawValue == "waitlist")
    #expect(later.signup != .open && later.signup != .invite && later.signup != .closed)
}
