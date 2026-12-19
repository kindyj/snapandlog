import Foundation
import SnapLogCore
import Testing

// The user, and the answers to signing in and up, as the server sends them (`publicUser` in server/app.js,
// POST /api/login and POST /api/register in server/account-routes.js). The answers are ServerAnswers', printed by the
// server itself.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(text.utf8))
}

@Test func aSignUpWithAnAddressSaysWhetherItsEmailWasSent() throws {
    let answer = try decode(SignedIn.self, ServerAnswers.registerWithEmail)
    #expect(answer.token == ServerAnswers.token)
    #expect(answer.emailSent == true)
    let user = answer.user
    #expect(user.id == 1)
    #expect(user.name == "Pat")
    #expect(user.role == .user)
    #expect(!user.isAdmin)
    #expect(user.calorieGoal == 2000)
    #expect(user.hasPassword)
    #expect(user.google == nil)
    #expect(user.email?.address == "pat@example.com")
    #expect(user.email?.confirmed == false)
    #expect(user.healthConsent?.at == "2026-12-08 13:47:35")
    #expect(user.healthConsent?.version == "2026-12-06")
    #expect(!user.needsConsent)
    #expect(!user.aiNeedsEmail)
    #expect(user.ai == nil)
}

@Test func aSignInHasNoEmailSent() throws {
    let answer = try decode(SignedIn.self, ServerAnswers.login)
    #expect(answer.token == ServerAnswers.token)
    #expect(answer.emailSent == nil)
    #expect(answer.user.name == "Sam")
    #expect(answer.user.email == nil)
}

@Test func aNewAccountHasNoneOfThePlansFields() throws {
    let user = try decode(UserAnswer.self, ServerAnswers.me).user
    #expect(user.sex == nil)
    #expect(user.birthDate == nil)
    #expect(user.heightIn == nil)
    #expect(user.activity == nil)
    #expect(user.pacePct == nil)
    #expect(user.goalWeightLb == nil)
    #expect(user.proteinGoalG == nil)
    #expect(user.goalDay == nil)
    #expect(user.planStartDay == nil)
    #expect(user.waistIn == nil)
    #expect(user.waistWeightLb == nil)
    #expect(user.shirtSize == nil)
    #expect(user.shirtWeightLb == nil)
}

@Test func everyFieldOfAUserIsRead() throws {
    let user = try decode(UserAnswer.self, ServerAnswers.meEveryFieldWithASeat).user
    #expect(user.sex == "female")
    #expect(user.birthDate == "1990-05-01")
    #expect(user.heightIn == 65.5)
    #expect(user.activity == 1.375)
    #expect(user.pacePct == 0.5)
    #expect(user.goalWeightLb == 140) // a whole number of pounds comes as 140, not 140.0
    #expect(user.proteinGoalG == 120)
    #expect(user.goalDay == "2027-06-01")
    #expect(user.planStartDay == "2026-12-01")
    #expect(user.waistIn == 32)
    #expect(user.waistWeightLb == 160.2)
    #expect(user.shirtSize == "M")
    #expect(user.shirtWeightLb == 158)
    #expect(user.google?.email == "pat@gmail.example")
    #expect(user.email?.address == "pat@example.com")
    #expect(user.email?.confirmed == true)

    let ai = try #require(user.ai)
    #expect(ai.per == .day)
    #expect(ai.allowed == 10)
    #expect(ai.used == 0)
    #expect(ai.left == 10)
    #expect(ai.renewsAt == "2026-12-09T00:00:00.000Z")
    #expect(!ai.sharedOut)
    #expect(!ai.paused)
    #expect(ai.heading == "AI uses today")
    #expect(ai.leftText == "10 of 10 AI uses left today.")
    #expect(ai.outText == "You have used all 10 of today's AI uses. More come on {date}.")
    #expect(ai.note?.at == "2027-01-07T13:47:38.000Z")
    #expect(ai.note?.text.hasPrefix("You hold an early-adopter seat") == true)
    #expect(ai.notice?.text.hasPrefix("Thank you for helping us test Snap and Log.") == true)
}

@Test func anOpenSignUpAccountWaitsForAnAddressAndHasItsMonthsUses() throws {
    let user = try decode(SignedIn.self, ServerAnswers.registerOpen).user
    #expect(user.aiNeedsEmail)
    let ai = try #require(user.ai)
    #expect(ai.per == .month)
    #expect(ai.allowed == 3)
    #expect(ai.left == 3)
    #expect(ai.renewsAt == "2027-01-01T00:00:00.000Z")
    #expect(ai.heading == "Free AI uses this month")
    #expect(ai.note == nil)
    #expect(ai.notice == nil)
}

// ---- not from the server's answers: what an older app must still read

@Test func aRoleOrPeriodAddedLaterIsKeptNotRefused() throws {
    let text = ServerAnswers.meEveryFieldWithASeat
        .replacingOccurrences(of: #""role":"user""#, with: #""role":"owner""#)
        .replacingOccurrences(of: #""per":"day""#, with: #""per":"week""#)
    let user = try decode(UserAnswer.self, text).user
    #expect(user.role.rawValue == "owner")
    #expect(!user.isAdmin)
    #expect(user.ai?.per.rawValue == "week")
}

@Test func anAdminIsAnAdmin() throws {
    let text = ServerAnswers.me.replacingOccurrences(of: #""role":"user""#, with: #""role":"admin""#)
    #expect(try decode(UserAnswer.self, text).user.isAdmin)
}

@Test func aFieldAddedLaterIsIgnored() throws {
    let text = ServerAnswers.me.replacingOccurrences(of: #""id":2,"#, with: #""id":2,"new_field":{"a":[1,2]},"#)
    #expect(try decode(UserAnswer.self, text).user.id == 2)
}

@Test func anAccountThatNeverAgreedIsAskedTo() throws {
    let text = ServerAnswers.me
        .replacingOccurrences(of: #""health_consent":{"at":"2026-12-08 13:47:35","version":"2026-12-06"}"#, with: #""health_consent":null"#)
        .replacingOccurrences(of: #""needs_consent":false"#, with: #""needs_consent":true"#)
    let user = try decode(UserAnswer.self, text).user
    #expect(user.healthConsent == nil)
    #expect(user.needsConsent)
}

@Test func aGoogleAccountThatGaveNoEmailHasAnEmptyOne() throws {
    let text = ServerAnswers.me
        .replacingOccurrences(of: #""google":null"#, with: #""google":{"email":""}"#)
        .replacingOccurrences(of: #""has_password":true"#, with: #""has_password":false"#)
    let user = try decode(UserAnswer.self, text).user
    #expect(user.google?.email == "")
    #expect(!user.hasPassword)
}
