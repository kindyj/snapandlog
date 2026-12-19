import SnapLogCore
import Testing

// The app's version as the server reads Snaplog-App-Version (`appVersion` and `versionBefore` in
// server/app-helpers.js). The rows are test/app-token.test.js's, in its order: "an app too old gets 403 ..."
// (with minAppVersion "2.1"), "with no minimum set, no app version is refused" (MIN_APP_VERSION "0"),
// and "a version the server cannot read ... is a 400".

/// Older than "2.1": refused as too old.
private let olderThan2_1 = ["2.0.9", "2.0", "2", "1.99.99", "0"]
/// Not older than "2.1": served. 2.10 is after 2.9, and a leading zero is read as a number.
private let notOlderThan2_1 = ["2.1", "2.1.0", "2.1.1", "2.10", "3", "10.0.0", "02.01"]
/// Not older than "0", the minimum while no app has shipped.
private let notOlderThan0 = ["0", "0.0.1", "1", "1.0", "999999999.0.0"]
/// Not versions: the server answers 400. "²" and other digits outside ASCII are not digits.
private let unreadable: [String?] = [
    "v1", "", "v2", "2.1-beta", "2.1.0.1", "2..1", ".2", "2.", "2,1", "1 2", "-1", "1234567890", "2.\u{B2}", nil,
]

@Test func anAppOlderThanTheMinimumIsBeforeIt() throws {
    let minimum = try #require(AppVersion("2.1"))
    for text in olderThan2_1 {
        let version = try #require(AppVersion(text), "\(text) is a version")
        #expect(version < minimum, "\(text) is before 2.1")
    }
    for text in notOlderThan2_1 {
        let version = try #require(AppVersion(text), "\(text) is a version")
        #expect(!(version < minimum), "\(text) is not before 2.1")
    }
}

@Test func withNoMinimumSetNoVersionIsBeforeIt() throws {
    let minimum = try #require(AppVersion("0"))
    for text in notOlderThan0 {
        let version = try #require(AppVersion(text), "\(text) is a version")
        #expect(!(version < minimum), "\(text) is not before 0")
    }
}

@Test func aVersionTheServerCannotReadIsNone() {
    for text in unreadable {
        #expect(AppVersion(text) == nil, "\(String(reflecting: text)) is not a version")
    }
}

@Test func aMissingPartCountsAsZero() {
    #expect(AppVersion("2.1")?.parts == [2, 1, 0])
    #expect(AppVersion("02.01") == AppVersion("2.1.0"))
    #expect(AppVersion("999999999.999999999.999999999")?.parts == [999_999_999, 999_999_999, 999_999_999])
}
