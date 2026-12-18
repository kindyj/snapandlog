import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// A request as it is sent (APIRequest.urlRequest): the app's version on every one, which is what makes
// it the app's to the server (`fromApp` in server/auth.js); the bearer token when signed in; a JSON body
// with its type (`jsonOnly` in server/app.js); no cookies; and a wait longer than Cloudflare's.

private struct Credentials: Encodable {
    let name: String
    let password: String
}

/// Sign-up's body, whose invite code is the one key not in snake_case.
private struct SignUp: Encodable {
    let name: String
    let familyCode: String
    let consentVersion: String

    enum CodingKeys: String, CodingKey {
        case name, familyCode
        case consentVersion = "consent_version"
    }
}

private let live = URL(string: "https://snapandlog.com")!

@Test func everyRequestSaysTheAppsVersionAndAsksForJSON() throws {
    let request = APIRequest.get("/api/config").urlRequest(baseURL: live, appVersion: "1.0", token: nil)
    #expect(request.url?.absoluteString == "https://snapandlog.com/api/config")
    #expect(request.httpMethod == "GET")
    #expect(request.value(forHTTPHeaderField: "Snaplog-App-Version") == "1.0")
    #expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
    #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    #expect(request.value(forHTTPHeaderField: "Content-Type") == nil)
    #expect(request.httpBody == nil)
}

@Test func aSignedInRequestCarriesItsBearerToken() {
    let request = APIRequest.get("/api/me").urlRequest(baseURL: live, appVersion: "0.1.0", token: ServerAnswers.token)
    #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer \(ServerAnswers.token)")
    #expect(request.value(forHTTPHeaderField: "Snaplog-App-Version") == "0.1.0")
    let empty = APIRequest.get("/api/me").urlRequest(baseURL: live, appVersion: "0.1.0", token: "")
    #expect(empty.value(forHTTPHeaderField: "Authorization") == nil, "no token is no header, not an empty one")
}

@Test func aBodyIsJSONWithEachKeyAsTheServerSpellsIt() throws {
    let login = try APIRequest.post("/api/login", json: Credentials(name: "Sam", password: "long/enough"))
        .urlRequest(baseURL: live, appVersion: "1.0", token: nil)
    #expect(login.httpMethod == "POST")
    #expect(login.value(forHTTPHeaderField: "Content-Type") == "application/json")
    #expect(String(decoding: try #require(login.httpBody), as: UTF8.self) == #"{"name":"Sam","password":"long/enough"}"#)

    let signUp = try APIRequest.post("/api/register", json: SignUp(name: "Pat", familyCode: "pancakes", consentVersion: "2026-12-06"))
    #expect(String(decoding: try #require(signUp.body), as: UTF8.self) == #"{"consent_version":"2026-12-06","familyCode":"pancakes","name":"Pat"}"#)

    #expect(try APIRequest.put("/api/me", json: ["calorie_goal": 1800]).method == "PUT")
    #expect(try APIRequest.delete("/api/me", json: ["password": "x"]).method == "DELETE")
    #expect(APIRequest.post("/api/logout").body == nil)
    #expect(APIRequest.delete("/api/weights/2026-12-08").method == "DELETE")
}

@Test func theSiteAndThePathMakeTheAddress() {
    for base in ["https://snapandlog.com", "https://snapandlog.com/", "http://127.0.0.1:8080", "http://127.0.0.1:8080/"] {
        let request = APIRequest.get("/api/meals/12/thumb?v=abc").urlRequest(baseURL: URL(string: base)!, appVersion: "1.0", token: nil)
        let site = base.hasSuffix("/") ? String(base.dropLast()) : base
        #expect(request.url?.absoluteString == site + "/api/meals/12/thumb?v=abc", "\(base)")
    }
}

@Test func noCookieIsSentOrKeptAndNothingIsCached() {
    let request = APIRequest.get("/api/me").urlRequest(baseURL: live, appVersion: "1.0", token: nil)
    #expect(!request.httpShouldHandleCookies)
    #expect(request.cachePolicy == .reloadIgnoringLocalCacheData)
}

@Test func anAICallWaitsLongerThanCloudflareWaitsForTheServer() throws {
    #expect(APIRequest.aiTimeout > 125)
    let analyze = try APIRequest.post("/api/analyze", json: ["note": "toast"])
    #expect(analyze.timeout == APIRequest.aiTimeout)
    #expect(analyze.urlRequest(baseURL: live, appVersion: "1.0", token: nil).timeoutInterval == APIRequest.aiTimeout)
    for path in ["/api/foods/lookup", "/api/foods/label", "/api/foods/lookups/12/ask"] {
        #expect(APIRequest.post(path).timeout == APIRequest.aiTimeout, "\(path)")
    }
}

@Test func everyOtherRequestWaitsAMinute() throws {
    #expect(APIRequest.defaultTimeout == 60)
    // Sign-in and the check at launch, which waited the AI call's 130 s on a stalled connection.
    let login = try APIRequest.post("/api/login", json: Credentials(name: "Sam", password: "long/enough"))
    #expect(login.urlRequest(baseURL: live, appVersion: "1.0", token: nil).timeoutInterval == 60)
    #expect(APIRequest.get("/api/me").timeout == 60)
    #expect(APIRequest.get("/api/days/2026-12-08").timeout == 60)
    #expect(try APIRequest.put("/api/meals/2", json: ["title": "Toast"]).timeout == 60)
    // A saved lookup used again uses no AI, and a GET of an AI route's path is no AI call.
    #expect(APIRequest.post("/api/foods/lookups/12/use").timeout == 60)
    #expect(APIRequest.get("/api/analyze").timeout == 60)
}
