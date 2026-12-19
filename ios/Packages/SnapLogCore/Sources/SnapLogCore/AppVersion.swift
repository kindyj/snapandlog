/// A version of the iPhone app as the server reads the Snaplog-App-Version header (issue #281):
/// `appVersion` and `versionBefore` in server/app-helpers.js. The server refuses an app older than its
/// MIN_APP_VERSION, so the app compares versions the same way, number by number: 2.9 before 2.10.
public struct AppVersion: Comparable, Hashable, Sendable {
    /// Always three numbers; a part not written counts as 0, so "2.1" is the same version as "2.1.0".
    public let parts: [Int]

    /// One to three whole numbers joined by dots, as Apple's CFBundleShortVersionString is ("1", "1.4",
    /// "1.4.2"), each of 1 to 9 ASCII digits. Nil for anything else, an empty or missing value included.
    public init?(_ text: String?) {
        guard let text else { return nil }
        var parts: [Int] = []
        var current = 0
        var digits = 0
        for b in text.utf8 {
            if b == JS.ascii(".") {
                guard digits > 0 else { return nil }
                parts.append(current)
                current = 0
                digits = 0
            } else if JS.isDigit(b) {
                digits += 1
                guard digits <= 9 else { return nil }
                current = current * 10 + Int(b - JS.ascii("0"))
            } else {
                return nil
            }
        }
        guard digits > 0 else { return nil }
        parts.append(current)
        guard parts.count <= 3 else { return nil }
        self.parts = parts + Array(repeating: 0, count: 3 - parts.count)
    }

    /// `versionBefore(a, b)`: `a` comes before `b` at the first number where they differ.
    public static func < (a: AppVersion, b: AppVersion) -> Bool {
        guard let i = a.parts.indices.first(where: { a.parts[$0] != b.parts[$0] }) else { return false }
        return a.parts[i] < b.parts[i]
    }
}
