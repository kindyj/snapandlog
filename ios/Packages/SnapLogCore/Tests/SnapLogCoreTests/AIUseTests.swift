import SnapLogCore
import Testing

// The requests after which the page asks for /api/me again (issue #65): `AI_USE` and
// `method === "POST" && AI_USE.test(url)` in `api()` in public/app.js. No JavaScript test covers it, so
// each row's answer was read from Node 22 running that line, cut out of public/app.js (2026-12-08).

private let cases: [(method: String, path: String, mayUse: Bool)] = [
    ("POST", "/api/analyze", true),
    ("POST", "/api/foods/lookup", true),
    ("POST", "/api/foods/label", true),
    ("POST", "/api/foods/lookups/12/ask", true),
    ("POST", "/api/foods/lookups/0/ask", true),
    ("POST", "/api/foods/lookups/12/use", false), // a saved lookup used again uses nothing
    ("POST", "/api/foods/lookups/ask", false),
    ("POST", "/api/foods/lookups//ask", false),
    ("POST", "/api/foods/lookups/1a/ask", false),
    ("POST", "/api/foods/lookups/-1/ask", false),
    ("POST", "/api/foods/lookups/\u{0661}/ask", false), // an Arabic-Indic one: JavaScript's \d is ASCII only
    ("POST", "/api/foods/lookups/12/ask/", false),
    ("POST", "/api/analyze?x=1", false), // the website tests the whole address it fetched
    ("POST", "/api/analyze/", false),
    ("POST", "/api/analyzed", false),
    ("POST", "/API/analyze", false),
    ("POST", "/api/foods/barcode/0123/serving-guess", false), // an AI call, but not one of the uses
    ("POST", "/api/foods/lookups", false),
    ("POST", "api/analyze", false),
    ("POST", "/api/analyze\n", false),
    ("GET", "/api/analyze", false),
    ("post", "/api/analyze", false),
    ("PUT", "/api/foods/label", false),
    ("POST", "/api/meals", false),
    ("GET", "/api/me", false),
]

@Test func theRequestsThatMayUseAnAIUseAreTheWebsitesOwn() {
    for (method, path, want) in cases {
        #expect(AIUse.mayUse(method: method, path: path) == want, "\(method) \(String(reflecting: path))")
    }
}
