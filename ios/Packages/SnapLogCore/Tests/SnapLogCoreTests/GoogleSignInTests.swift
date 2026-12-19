import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// Sign in with Google in the iPhone app (#351): the server's answers read (GoogleAnswers), the bodies as
// the server spells them, the trip to Google's page and back (PKCE, the state, the code, the ID token),
// the scheme the app registers, "Finish signing up", Settings' "Signing in" card, and what each refusal
// leads to.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(text.utf8))
}

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

private func failure(_ status: Int, _ body: String) -> APIError {
    APIError.from(status: status, body: Data(body.utf8), retryAfter: nil)!
}

private func user(_ text: String) throws -> User {
    try decode(UserAnswer.self, text).user
}

// ---- the server's answers

@Test func theConfigSaysWhetherGoogleIsOnForTheAppAndAnOlderServerSaysNothing() throws {
    let on = try decode(Config.self, ServerAnswers.configGoogle)
    #expect(on.googleApp)
    #expect(on.google)
    #expect(on.apple)
    #expect(try !decode(Config.self, ServerAnswers.configNoGoogleApp).googleApp)
    // A server from before the app had Google has no `google_app`: off, and the rest still read.
    let older = try decode(Config.self, ServerAnswers.config)
    #expect(!older.googleApp)
    #expect(older.signup == .invite)
}

@Test func anAccountSaysWhetherGoogleCanBeUnlinkedAndAnOlderServerNever() throws {
    #expect(try user(ServerAnswers.linkedPassword).canUnlinkGoogle)
    #expect(try user(ServerAnswers.linkedApple).canUnlinkGoogle)
    #expect(try !user(ServerAnswers.meGoogleOnly).canUnlinkGoogle)
    #expect(try !user(ServerAnswers.mePasswordNothingLinked).canUnlinkGoogle)
    // From before the server said: never offered.
    let older = try user(ServerAnswers.meEveryFieldWithASeat)
    #expect(older.google?.email == "pat@gmail.example")
    #expect(!older.canUnlinkGoogle)
}

@Test func theNoncesClaimIsWhatTheServerExpectsInTheIDToken() throws {
    let nonce = try decode(GoogleNonce.self, ServerAnswers.googleNonce)
    #expect(nonce.expiresIn == 600)
    #expect(nonce.claim == ServerAnswers.googleNonceClaim)
    #expect(try decode(GoogleNonce.self, ServerAnswers.linkNonce).expiresIn == 600)
    #expect(try decode(GoogleNonce.self, ServerAnswers.googleDeleteNonce).expiresIn == 600)
}

@Test func aGoogleAccountNobodyHasGivesTheSignUpAndASignInIsNeverReadAsOne() throws {
    #expect(try decode(GoogleSignUpPending.self, ServerAnswers.googleNeedsSignUp) == GoogleSignUpPending(
        signupToken: "fWclnYnky4JGqH6jzIWGAddZmuOEAq6nzv7kBOOk0Ck", email: "pat@example.com", name: "Pat", expiresIn: 900
    ))
    #expect(throws: DecodingError.self) { try decode(GoogleSignUpPending.self, ServerAnswers.googleSignedIn) }
    #expect(throws: DecodingError.self) { try decode(GoogleSignUpPending.self, #"{"needs_signup":false,"signup_token":"x"}"#) }
}

@Test func theBodiesAreSpelledAsTheServerReadsThem() throws {
    #expect(try json(GoogleTokenBody(idToken: "fake:pat:\(ServerAnswers.googleNonceClaim)", nonce: "n.1")) ==
        #"{"id_token":"fake:pat:\#(ServerAnswers.googleNonceClaim)","nonce":"n.1"}"#)
    #expect(try json(GoogleSignUpBody(signupToken: "tok", name: "Pat", adult: true, healthConsent: false, consentVersion: "2026-12-06", familyCode: "pancakes")) ==
        #"{"adult":true,"consent_version":"2026-12-06","familyCode":"pancakes","health_consent":false,"name":"Pat","signup_token":"tok"}"#)
    #expect(try json(GoogleSignUpBody(signupToken: "tok", name: "Pat", adult: true, healthConsent: true, consentVersion: "v", familyCode: nil)) ==
        #"{"adult":true,"consent_version":"v","health_consent":true,"name":"Pat","signup_token":"tok"}"#)
}

@Test func aGoogleSignInTheServerCouldNotCheckIsItsOwnKindNotTheEndOfTheSession() {
    #expect(failure(401, ServerAnswers.googleFailed).kind == .googleFailed)
    #expect(failure(401, ServerAnswers.googleFailed).message == "That Google sign-in could not be checked. Sign in with Google again.")
    #expect(failure(401, ServerAnswers.pleaseSignIn).kind == .notSignedIn)
    #expect(failure(401, #"{"error":"x","google_failed":"yes"}"#).kind == .notSignedIn, "only true counts")
}

// ---- the client id and the scheme

/// Google's rule for an iOS client's scheme, checked by hand against the id: its dot-separated fields
/// in the reverse order.
@Test func theSchemeIsTheClientIDReversedAndTheRedirectHasOneSlash() {
    #expect(GoogleOAuth.clientID == "854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1.apps.googleusercontent.com")
    #expect(GoogleOAuth.redirectScheme == "com.googleusercontent.apps.854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1")
    #expect(GoogleOAuth.redirectURI == "com.googleusercontent.apps.854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1:/oauth2callback")
}

/// The app registers the scheme in both its Info.plist files (Release's, and Debug's, which is Release's
/// plus the exception for the UI tests' server), and project.yml names Release's as the app's. Reads the
/// repository's ios/ folder, as PhotosTests does.
@Test func theAppRegistersTheSchemeInBothItsInfoPlists() throws {
    var ios = URL(fileURLWithPath: #filePath) // ios/Packages/SnapLogCore/Tests/SnapLogCoreTests/GoogleSignInTests.swift
    for _ in 0..<5 { ios.deleteLastPathComponent() }
    for name in ["SnapAndLog-Info.plist", "SnapAndLog-Debug-Info.plist"] {
        let data = try Data(contentsOf: ios.appendingPathComponent(name))
        let plist = try #require(try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any], "\(name)")
        let types = try #require(plist["CFBundleURLTypes"] as? [[String: Any]], "\(name) has no CFBundleURLTypes")
        let schemes = types.flatMap { $0["CFBundleURLSchemes"] as? [String] ?? [] }
        #expect(schemes == [GoogleOAuth.redirectScheme], "\(name)")
        // Plain http to the UI tests' server is for Debug only.
        #expect((plist["NSAppTransportSecurity"] != nil) == (name == "SnapAndLog-Debug-Info.plist"), "\(name)")
    }
    let project = try String(contentsOf: ios.appendingPathComponent("project.yml"), encoding: .utf8)
    #expect(project.contains("INFOPLIST_FILE: SnapAndLog-Info.plist"), "project.yml does not name SnapAndLog-Info.plist")
    #expect(project.contains("INFOPLIST_FILE: SnapAndLog-Debug-Info.plist"), "project.yml does not name the Debug plist")
}

// ---- the trip to Google's page and back

/// RFC 7636's own example (Appendix B): its 32 bytes, its verifier and its challenge.
private let rfcBytes: [UInt8] = [
    116, 24, 223, 180, 151, 153, 224, 37, 79, 250, 96, 125, 216, 173, 187, 186,
    22, 212, 37, 77, 105, 214, 191, 240, 91, 88, 5, 88, 83, 132, 141, 121,
]
private let flow = GoogleOAuth.Flow(nonceClaim: ServerAnswers.googleNonceClaim, verifierBytes: rfcBytes, stateBytes: Array(0..<32))

@Test func theVerifierAndChallengeAreRFC7636s() {
    #expect(flow.verifier == "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
    #expect(flow.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    // Node's Buffer.from([0, 1, ... 31]).toString("base64url").
    #expect(flow.state == "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")
}

@Test func eachTripIsNewAndItsVerifierIsOfALengthRFC7636Takes() {
    let one = GoogleOAuth.Flow.random(nonceClaim: "c")
    let two = GoogleOAuth.Flow.random(nonceClaim: "c")
    #expect(one.verifier != two.verifier)
    #expect(one.state != two.state)
    #expect(one.verifier != one.state)
    #expect(one.verifier.count == 43)
    let unreserved = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    #expect(one.verifier.allSatisfy(unreserved.contains))
}

@Test func googlesPageIsAskedAsTheServerAsksItForTheWebsite() {
    #expect(flow.authorizationURL.absoluteString ==
        "https://accounts.google.com/o/oauth2/v2/auth" +
        "?client_id=854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1.apps.googleusercontent.com" +
        "&response_type=code" +
        "&scope=openid%20email%20profile" +
        "&redirect_uri=com.googleusercontent.apps.854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1%3A%2Foauth2callback" +
        "&state=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" +
        "&nonce=\(ServerAnswers.googleNonceClaim)" +
        "&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" +
        "&code_challenge_method=S256" +
        "&prompt=select_account")
}

private func back(_ query: String, path: String = "/oauth2callback", scheme: String = GoogleOAuth.redirectScheme) -> URL {
    URL(string: "\(scheme):\(path)?\(query)")!
}

@Test func theCodeIsTakenOnlyFromTheAnswerToThisTrip() throws {
    let state = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
    // As Google sends it: the state, the code (with its "/" written %2F), the scopes.
    #expect(try flow.code(from: back("state=\(state)&code=4%2F0AeanS0a-b_c&scope=email%20profile%20openid&authuser=0&prompt=consent")) == "4/0AeanS0a-b_c")
    // The person said no on Google's page: as closing the sheet.
    #expect(throws: GoogleSignInError.cancelled) { try flow.code(from: back("error=access_denied&state=\(state)")) }
    // Anything else is a failure.
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("error=server_error&state=\(state)")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("state=another&code=4%2Fx")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("code=4%2Fx")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("error=access_denied&state=another")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("state=\(state)")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("state=\(state)&code=")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("state=\(state)&code=4%2Fx", path: "/elsewhere")) }
    #expect(throws: GoogleSignInError.failed) { try flow.code(from: back("state=\(state)&code=4%2Fx", scheme: "com.example.app")) }
}

@Test func theCodeIsExchangedWithTheVerifierAndNoSecret() throws {
    let request = flow.tokenRequest(code: "4/0AeanS0a-b_c")
    #expect(request.url?.absoluteString == "https://oauth2.googleapis.com/token")
    #expect(request.httpMethod == "POST")
    #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/x-www-form-urlencoded")
    #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    #expect(request.value(forHTTPHeaderField: "Snaplog-App-Version") == nil, "the app's header goes to its own server only")
    let body = String(decoding: try #require(request.httpBody), as: UTF8.self)
    #expect(body ==
        "client_id=854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1.apps.googleusercontent.com" +
        "&code=4%2F0AeanS0a-b_c" +
        "&code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk" +
        "&grant_type=authorization_code" +
        "&redirect_uri=com.googleusercontent.apps.854526565255-javn1g0fj06j7pf8jcpr83ahlu77upv1%3A%2Foauth2callback")
    #expect(!body.contains("client_secret"))
}

@Test func onlyAnAnswerWithAnIDTokenGivesOne() throws {
    let answer = #"{"access_token":"ya29.x","expires_in":3599,"scope":"openid email profile","token_type":"Bearer","id_token":"eyJ.a.b"}"#
    #expect(try GoogleOAuth.idToken(from: Data(answer.utf8), status: 200) == "eyJ.a.b")
    #expect(throws: GoogleSignInError.failed) {
        try GoogleOAuth.idToken(from: Data(#"{"error":"invalid_grant","error_description":"Bad Request"}"#.utf8), status: 400)
    }
    #expect(throws: GoogleSignInError.failed) { try GoogleOAuth.idToken(from: Data(answer.utf8), status: 500) }
    #expect(throws: GoogleSignInError.failed) { try GoogleOAuth.idToken(from: Data(#"{"access_token":"ya29.x"}"#.utf8), status: 200) }
    #expect(throws: GoogleSignInError.failed) { try GoogleOAuth.idToken(from: Data(#"{"id_token":""}"#.utf8), status: 200) }
    #expect(throws: GoogleSignInError.failed) { try GoogleOAuth.idToken(from: Data("<html>".utf8), status: 200) }
}

/// Google's token endpoint, stood in for: one answer, or one failure, and the request it was sent.
private actor TokenEndpoint: HTTPTransport {
    enum Answer: Sendable {
        case success(Int, String)
        case failure(any Error & Sendable)
    }

    private let answer: Answer
    private(set) var sent: [URLRequest] = []

    init(_ answer: Answer) {
        self.answer = answer
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        sent.append(request)
        switch answer {
        case .failure(let error):
            throw error
        case .success(let status, let body):
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [:])!)
        }
    }
}

private struct Offline: Error {}

@Test func theExchangeGivesTheIDTokenOrSaysWhyNot() async throws {
    let google = TokenEndpoint(.success(200, #"{"id_token":"eyJ.a.b","access_token":"ya29.x"}"#))
    #expect(try await flow.idToken(code: "4/x", transport: google) == "eyJ.a.b")
    #expect(await google.sent.map { $0.url?.host } == ["oauth2.googleapis.com"])

    await #expect(throws: GoogleSignInError.failed) {
        try await flow.idToken(code: "4/x", transport: TokenEndpoint(.success(400, #"{"error":"invalid_grant"}"#)))
    }
    await #expect(throws: GoogleSignInError.failed) { try await flow.idToken(code: "4/x", transport: TokenEndpoint(.failure(Offline()))) }
    await #expect(throws: GoogleSignInError.cancelled) {
        try await flow.idToken(code: "4/x", transport: TokenEndpoint(.failure(CancellationError())))
    }
    #expect(GoogleSignInError.sentence == "Sign in with Google did not finish. Try again.")
}

// ---- "Finish signing up"

@Test func theSignUpFormStartsWithGooglesNameAndHoldsBackWhatABrowserWould() throws {
    #expect(GoogleSignUpForm(name: "Pat").name == "Pat")
    #expect(GoogleSignUpForm(name: String(repeating: "a", count: 40)).name.count == 30)

    var form = GoogleSignUpForm(name: "")
    #expect(form.missing(askingForTheCode: true) == .name, "the name is required for a Google sign-up")
    form.name = "Pat"
    #expect(form.missing(askingForTheCode: true) == .code)
    #expect(form.missing(askingForTheCode: false) == nil)
    form.code = "pancakes"
    #expect(form.missing(askingForTheCode: true) == nil)
    // Spaces are sent, as the page sends them; the server says why not.
    form.name = "   "
    #expect(form.missing(askingForTheCode: true) == nil)

    form.name = "Pat"
    form.adult = true
    #expect(form.body(signupToken: "tok", consentVersion: "2026-12-06", askingForTheCode: true) ==
        GoogleSignUpBody(signupToken: "tok", name: "Pat", adult: true, healthConsent: false, consentVersion: "2026-12-06", familyCode: "pancakes"))
    #expect(form.body(signupToken: "tok", consentVersion: "2026-12-06", askingForTheCode: false).familyCode == nil)

    #expect(GoogleSignUpForm.asksForTheCode(try decode(Config.self, ServerAnswers.configGoogle)))
    #expect(!GoogleSignUpForm.asksForTheCode(try decode(Config.self, ServerAnswers.configOpen)))
}

@Test func theSignUpsWordsAreThePagesAndTheAppsOwn() {
    #expect(GoogleSignUpForm.intro(email: "pat@example.com") == "You are signing up with your Google account (pat@example.com). A few more things and you are in.")
    #expect(GoogleSignUpForm.intro(email: "") == "You are signing up with your Google account. A few more things and you are in.")
    // ---- not on the page
    #expect(GoogleSignUpForm.existingAccount == "Already have an account with a password? This makes a new, empty account: go back, sign in with your name and password, and link Google in Settings instead.")
}

@Test func eachGoogleSignUpRefusalLeadsWhereItShould() {
    #expect(GoogleSignUpRefusal.from(failure(410, ServerAnswers.googleSignUpExpired)) == .startAgain("That took too long. Sign in with Google again."))
    #expect(GoogleSignUpRefusal.from(failure(400, ServerAnswers.googleSignUpBlankName)) ==
        .show("That name shows as blank. Use at least one letter, number, symbol or emoji."))
    #expect(GoogleSignUpRefusal.from(failure(400, ServerAnswers.signUpNoAdult)) == .show("Tick the box to say you are 18 or older. Snap and Log is for adults only."))
    #expect(GoogleSignUpRefusal.from(failure(403, ServerAnswers.signUpWrongCode)) == .show("That invite code is not right."))
    #expect(GoogleSignUpRefusal.from(failure(409, ServerAnswers.signUpNameTaken)) == .showAndCheckTheWording("That name is taken."))
    #expect(GoogleSignUpRefusal.from(failure(429, ServerAnswers.signUpFull)) == .show("Sign-ups are full for today. Try again tomorrow."))
    #expect(GoogleSignUpRefusal.from(APIError.noConnection) == .show("No connection to the server."))
    #expect(GoogleSignUpRefusal.from(StaleAnswer()) == .nothing)
    #expect(GoogleSignUpRefusal.from(CancellationError()) == .nothing)
}

@Test func theLineUnderTheButtonsNamesTheProvidersThatAreOn() {
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: true, apple: true, google: true) ==
        "After you continue with Apple or Google, you will be asked for a name and the invite code, and to tick two boxes.")
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: false, apple: true, google: true) ==
        "After you continue with Apple or Google, you will be asked for a name, and to tick two boxes.")
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: true, apple: false, google: true) ==
        "After you continue with Google, you will be asked for a name and the invite code, and to tick two boxes.")
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: false, apple: true, google: false) ==
        "After you continue with Apple, you will be asked for a name, and to tick two boxes.")
    #expect(PasswordSignUpForm.providersNote(askingForTheCode: true, apple: false, google: false) == nil)
}

// ---- Settings: "Signing in", and deleting an account that has only Google

@Test func theSigningInCardSaysTheWaysInAndWhatIsLinked() throws {
    let password = try user(ServerAnswers.mePasswordNothingLinked)
    #expect(SigningIn.ways(password) == "With your name and password.")
    #expect(SigningIn.appleLine(password) == nil)
    #expect(SigningIn.googleLine(password) == nil)
    #expect(SigningIn.unlinkNote(password) == nil)

    let linked = try user(ServerAnswers.linkedPassword)
    #expect(SigningIn.ways(linked) == "With your name and password.")
    #expect(SigningIn.googleLine(linked) == "Google account linked: sam@example.com")
    #expect(SigningIn.unlinkNote(linked) == nil, "the password still opens it")

    let googleOnly = try user(ServerAnswers.meGoogleOnly)
    #expect(SigningIn.ways(googleOnly) == "With Google only. This account has no password.")
    #expect(SigningIn.googleLine(googleOnly) == "Google account linked: pat@example.com")
    #expect(SigningIn.unlinkNote(googleOnly) == nil)

    let both = try user(ServerAnswers.linkedApple)
    #expect(SigningIn.ways(both) == "With Google or Apple. This account has no password.")
    #expect(SigningIn.appleLine(both) == "Apple account linked: ann@privaterelay.example")
    #expect(SigningIn.unlinkNote(both) == "Once Google is unlinked, this account signs in only with Apple.")

    let appleOnly = try user(ServerAnswers.meAppleOnly)
    #expect(SigningIn.ways(appleOnly) == "With Apple only. This account has no password.")
    #expect(SigningIn.googleLine(appleOnly) == nil)

    // Google gave no address.
    let noAddress = try user(ServerAnswers.linkedPassword.replacingOccurrences(of: #""google":{"email":"sam@example.com"}"#, with: #""google":{"email":""}"#))
    #expect(SigningIn.googleLine(noAddress) == "Google account linked.")
    #expect(SigningIn.linked == "Your Google account is linked. You can sign in with it from now on.")
    #expect(SigningIn.unlinked == "Your Google account is unlinked.")
}

@Test func eachLinkingRefusalLeadsWhereItShould() {
    #expect(SigningIn.refusal(for: failure(409, ServerAnswers.linkTaken)) ==
        .showAndCheckTheAccount("That Google account already opens a different account here, so it was not linked."))
    #expect(SigningIn.refusal(for: failure(409, ServerAnswers.linkAlready)) ==
        .showAndCheckTheAccount("A Google account is already linked. Unlink it first to link another."))
    #expect(SigningIn.refusal(for: failure(409, ServerAnswers.unlinkOnlyWay)) ==
        .showAndCheckTheAccount("Google is the only way into this account, so it cannot be unlinked."))
    #expect(SigningIn.refusal(for: failure(401, ServerAnswers.googleFailed)) ==
        .show("That Google sign-in could not be checked. Sign in with Google again."))
    // The app's Google routes are off on this server.
    #expect(SigningIn.refusal(for: failure(404, ServerAnswers.notFound)) ==
        .show("Sign in with Google is not on for this server, so a Google account cannot be linked from the app."))
    #expect(SigningIn.refusal(for: failure(401, ServerAnswers.pleaseSignIn)) == .nothing)
    #expect(SigningIn.refusal(for: StaleAnswer()) == .nothing)
    #expect(SigningIn.refusal(for: APIError.noConnection) == .show("No connection to the server."))
}

@Test func anAccountWithOnlyGoogleIsDeletedWithGoogle() throws {
    #expect(AccountDeletion.way(for: try user(ServerAnswers.meGoogleOnly)) == .google)
    // Apple and Google, no password: Apple's, as before.
    #expect(AccountDeletion.way(for: try user(ServerAnswers.linkedApple)) == .apple)
    #expect(AccountDeletion.way(for: try user(ServerAnswers.linkedPassword)) == .password)
    #expect(AccountDeletion.refusal(for: failure(403, ServerAnswers.googleDeleteWrongAccount)) ==
        .show("That is not the Google account linked to this one. Nothing was deleted."))
    #expect(AccountDeletion.refusal(for: failure(401, ServerAnswers.googleFailed)) ==
        .show("That Google sign-in could not be checked. Sign in with Google again."))
    #expect(AccountDeletion.refusal(for: failure(409, ServerAnswers.deleteHasPassword)) ==
        .showAndCheckTheAccount("This account has a password. Confirm with your password instead."))
}
