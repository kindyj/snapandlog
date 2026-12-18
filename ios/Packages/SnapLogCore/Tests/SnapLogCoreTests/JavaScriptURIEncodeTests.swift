import SnapLogCore
import Testing

// JS.encodeURIComponent, which `thumbUrl` uses for the photo's tag. Every expected value was read from
// Node 22's own encodeURIComponent; no JavaScript test of the page runs it.

/// `[text, encodeURIComponent(text)]`.
private let cases: [(text: String, encoded: String)] = [
    // ---- not in the JavaScript tests
    (
        String(decoding: (0..<128).map { UInt8($0) }, as: UTF8.self),
        "%00%01%02%03%04%05%06%07%08%09%0A%0B%0C%0D%0E%0F%10%11%12%13%14%15%16%17%18%19%1A%1B%1C%1D%1E%1F%20!%22%23%24%25%26'()*%2B%2C-.%2F0123456789%3A%3B%3C%3D%3E%3F%40ABCDEFGHIJKLMNOPQRSTUVWXYZ%5B%5C%5D%5E_%60abcdefghijklmnopqrstuvwxyz%7B%7C%7D~%7F"
    ),
    ("", ""),
    ("é", "%C3%A9"),
    ("😀", "%F0%9F%98%80"),
    ("\u{A0}", "%C2%A0"),
    ("\u{2028}", "%E2%80%A8"),
    ("ß", "%C3%9F"),
    ("日本", "%E6%97%A5%E6%9C%AC"),
    ("\u{10FFFF}", "%F4%8F%BF%BF"),
    ("\u{FFFD}", "%EF%BF%BD"),
]

@Test func encodeURIComponentKeepsOnlyWhatJavaScriptKeeps() {
    for (text, encoded) in cases {
        #expect(JS.encodeURIComponent(text) == encoded, "\(String(reflecting: text))")
    }
}
