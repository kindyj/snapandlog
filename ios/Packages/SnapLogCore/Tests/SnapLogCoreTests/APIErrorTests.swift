import Foundation
import SnapLogCore
import Testing

// What each answer means for the app (APIError.from): `app_too_old` first, on any status; then the
// status, with `wrong_password` and `needs_email`; the message is the server's `error`, or
// "Request failed (<status>)." as in `api()` in public/app.js. The first rows are the server's own
// answers (ServerAnswers); those after it are its messages for answers that are hard to cause in a
// test, copied from server/app.js, server/barcode-routes.js, server/analyze.js and server/auth.js, and
// then answers from something in front of it.

private struct Row {
    let status: Int
    let body: String
    var retryAfter: String? = nil
    let kind: APIError.Kind
    let message: String
    var wait: Int? = nil
    var label = false
}

private let tooOld = "This version of the app is too old. Update Snap and Log to keep using it."

private let rows: [Row] = [
    Row(status: 403, body: ServerAnswers.appTooOld, kind: .appTooOld(minAppVersion: "2.1"), message: tooOld),
    Row(status: 400, body: ServerAnswers.noVersion, kind: .refused,
        message: "A request from the app must say the app's version in Snaplog-App-Version, as one to three whole numbers such as 1.4.2."),
    Row(status: 401, body: ServerAnswers.pleaseSignIn, kind: .notSignedIn, message: "Please sign in."),
    Row(status: 401, body: ServerAnswers.wrongNameOrPassword, kind: .notSignedIn, message: "Wrong name or password."),
    Row(status: 401, body: ServerAnswers.wrongPassword, kind: .wrongPassword, message: "Wrong password."),
    Row(status: 403, body: ServerAnswers.needsEmail, kind: .needsEmail,
        message: "The AI needs a confirmed email address or a linked Google account, and this server cannot confirm either yet. You can still log by barcode, by typing the numbers, or by logging a past meal again."),
    Row(status: 409, body: ServerAnswers.nameTaken, kind: .conflict, message: "That name is taken."),
    Row(status: 413, body: ServerAnswers.tooLarge, kind: .tooLarge, message: "That request is too large."),
    Row(status: 429, body: ServerAnswers.nameWait, retryAfter: "1", kind: .tooMany,
        message: "Too many wrong tries for that name. Wait 1 second and try again.", wait: 1),
    // ---- the server's messages, from its code
    Row(status: 503, body: #"{"error":"The server is busy. Try again in a few seconds."}"#, retryAfter: "5", kind: .unavailable,
        message: "The server is busy. Try again in a few seconds.", wait: 5), // Busy in server/auth.js
    Row(status: 429, body: #"{"error":"You have used all 20 AI estimates for today. Enter the meal by hand."}"#, kind: .tooMany,
        message: "You have used all 20 AI estimates for today. Enter the meal by hand."), // the daily cap
    Row(status: 503, body: #"{"error":"The server is restarting. Try again in a minute. Enter the meal by hand."}"#, kind: .unavailable,
        message: "The server is restarting. Try again in a minute. Enter the meal by hand."),
    Row(status: 507, body: #"{"error":"Snap and Log has run out of storage space, so nothing new can be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."}"#,
        kind: .storageFull,
        message: "Snap and Log has run out of storage space, so nothing new can be saved right now. Everything already saved is safe: you can still see it, download it, delete it, and edit it without adding to it."),
    Row(status: 429, body: #"{"error":"That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead.","label":true}"#,
        kind: .tooMany, message: "That is a lot of barcodes in a minute. Wait a minute, or photograph the nutrition label instead.", label: true),
    Row(status: 403, body: #"{"error":"That invite code is not right."}"#, kind: .refused, message: "That invite code is not right."),
    Row(status: 404, body: #"{"error":"Not found."}"#, kind: .refused, message: "Not found."),
    Row(status: 502, body: #"{"error":"The AI had a problem. Try again."}"#, kind: .refused, message: "The AI had a problem. Try again."),
    // ---- not the server's: what the app must still read
    Row(status: 200, body: ServerAnswers.appTooOld, kind: .appTooOld(minAppVersion: "2.1"), message: tooOld), // on any status
    Row(status: 403, body: #"{"error":"Too old.","app_too_old":true}"#, kind: .appTooOld(minAppVersion: nil), message: "Too old."),
    Row(status: 403, body: #"{"error":"Too old.","app_too_old":1}"#, kind: .refused, message: "Too old."), // only `true` says it
    Row(status: 403, body: "<!DOCTYPE html><title>Just a moment...</title>", kind: .refused, message: "Request failed (403)."),
    Row(status: 502, body: "<html>Bad gateway</html>", kind: .refused, message: "Request failed (502)."),
    Row(status: 524, body: "", kind: .refused, message: "Request failed (524)."), // Cloudflare gave up waiting
    Row(status: 401, body: "", kind: .notSignedIn, message: "Request failed (401)."), // the status decides, as on the page
    Row(status: 400, body: #"{"error":""}"#, kind: .refused, message: "Request failed (400)."), // `data?.error ||`
    Row(status: 400, body: #"{"error":5}"#, kind: .refused, message: "Request failed (400)."),
    Row(status: 400, body: #"["error"]"#, kind: .refused, message: "Request failed (400)."),
    Row(status: 401, body: #"{"error":"Wrong password.","wrong_password":"yes"}"#, kind: .notSignedIn, message: "Wrong password."),
    Row(status: 429, body: ServerAnswers.nameWait, retryAfter: " 30\t", kind: .tooMany,
        message: "Too many wrong tries for that name. Wait 1 second and try again.", wait: 30),
    Row(status: 503, body: #"{"error":"Busy."}"#, retryAfter: "Wed, 09 Dec 2026 07:28:00 GMT", kind: .unavailable, message: "Busy."),
    Row(status: 503, body: #"{"error":"Busy."}"#, retryAfter: "-1", kind: .unavailable, message: "Busy."),
    Row(status: 503, body: #"{"error":"Busy."}"#, retryAfter: "+5", kind: .unavailable, message: "Busy."),
    Row(status: 503, body: #"{"error":"Busy."}"#, retryAfter: "1.5", kind: .unavailable, message: "Busy."),
    Row(status: 503, body: #"{"error":"Busy."}"#, retryAfter: "", kind: .unavailable, message: "Busy."),
    Row(status: 503, body: #"{"error":"Busy."}"#, retryAfter: "99999999999999999999", kind: .unavailable, message: "Busy."),
]

@Test func eachAnswerHasItsKindMessageAndWait() throws {
    for (i, row) in rows.enumerated() {
        let error = try #require(APIError.from(status: row.status, body: Data(row.body.utf8), retryAfter: row.retryAfter), "row \(i)")
        #expect(error.kind == row.kind, "row \(i)")
        #expect(error.status == row.status, "row \(i)")
        #expect(error.message == row.message, "row \(i)")
        #expect(error.retryAfter == row.wait, "row \(i)")
        #expect(error.label == row.label, "row \(i)")
    }
}

@Test func aSuccessIsTheAnswerWhateverItsBody() {
    for status in [200, 201, 204, 299] {
        #expect(APIError.from(status: status, body: Data(ServerAnswers.me.utf8), retryAfter: nil) == nil)
        #expect(APIError.from(status: status, body: Data(), retryAfter: "5") == nil)
        #expect(APIError.from(status: status, body: Data(ServerAnswers.wrongPassword.utf8), retryAfter: nil) == nil)
    }
}

@Test func noAnswerIsNoConnection() {
    #expect(APIError.noConnection.kind == .noConnection)
    #expect(APIError.noConnection.status == nil)
    #expect(APIError.noConnection.message == "No connection to the server.")
}
