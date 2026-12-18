@testable import SnapLogCore
import Testing

// `decodeURIComponent` and the path of `new URL(text)`, which the Digital Link reading in GS1.swift
// leans on. No JavaScript test covers them alone: every expected value was read from Node 22.23.5.

private let gtin = "09506000134352"

/// `[text, decodeURIComponent(text)]`; nil where it throws a URIError.
private let decodeCases: [(text: String, decoded: String?)] = [
    // ---- not in the JavaScript tests
    ("", ""),
    ("abc", "abc"),
    ("%41", "A"),
    ("%4a", "J"),
    ("%4A", "J"),
    ("%", nil),
    ("%4", nil),
    ("%4g", nil),
    ("%zz", nil),
    ("a%2Fb", "a/b"),
    ("%C3%A9", "\u{E9}"),
    ("%c3%a9", "\u{E9}"),
    ("%C3", nil),
    ("%C3%", nil),
    ("%C3%A", nil),
    ("%C3A9", nil),
    ("%C3%41", nil),
    ("%C0%80", nil),
    ("%C1%BF", nil),
    ("%C2%80", "\u{80}"),
    ("%DF%BF", "\u{7FF}"),
    ("%E0%80%80", nil),
    ("%E0%9F%BF", nil),
    ("%E0%A0%80", "\u{800}"),
    ("%ED%9F%BF", "\u{D7FF}"),
    ("%ED%A0%80", nil),
    ("%ED%BF%BF", nil),
    ("%EF%BF%BF", "\u{FFFF}"),
    ("%F0%8F%BF%BF", nil),
    ("%F0%90%80%80", "\u{10000}"),
    ("%F4%8F%BF%BF", "\u{10FFFF}"),
    ("%F4%90%80%80", nil),
    ("%F5%80%80%80", nil),
    ("%F8%88%80%80%80", nil),
    ("%FF", nil),
    ("%80", nil),
    ("%BF", nil),
    ("\u{E9}", "\u{E9}"),
    ("\u{1F600}", "\u{1F600}"),
    ("%F0%9F%98%80", "\u{1F600}"),
    ("%E2%82%AC%", nil),
    ("100%", nil),
    ("%%41", nil),
    ("%E2%82", nil),
    ("%E2%82%A", nil),
    ("%E2%82%ACx", "\u{20AC}x"),
    ("%E2%82AC", nil),
    ("%E2%82%AC%41", "\u{20AC}A"),
    ("%00", "\u{0}"),
    ("%7F", "\u{7F}"),
]

@Test func decodeURIComponentDecodesAsJavaScriptDoesAndFailsWhereItThrows() {
    for (text, want) in decodeCases {
        #expect(JS.decodeURIComponent(text) == want, "\(String(reflecting: text))")
    }
}

/// `new URL(text).pathname` as `urlPath` gives it: nil where `new URL` throws.
private func pathname(_ text: String) -> String? {
    JS.urlPath(Array(text.utf16)).map { "/" + $0.map { String(decoding: $0, as: UTF16.self) }.joined(separator: "/") }
}

/// `[address, new URL(address).pathname]`; nil where `new URL` throws. Each starts "http://" or
/// "https://" and holds no unit up to U+0020 and no backslash, as `gtinFromDigitalLink` makes sure.
private let pathnameCases: [(address: String, pathname: String?)] = [
    // ---- not in the JavaScript tests
    // Dot segments, "." and "..", plain or percent-encoded.
    ("https://e.com/x/../01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com/01/%2e/\(gtin)", "/01/\(gtin)"),
    ("https://e.com/01/%2E%2e/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com/a/.%2E/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com/a/%2e./b", "/b"),
    ("https://e.com/a/.../b", "/a/.../b"),
    ("https://e.com/a/%2e%2e%2e/b", "/a/%2e%2e%2e/b"),
    ("https://e.com/a/%2f/b", "/a/%2f/b"),
    ("https://e.com/a/./", "/a/"),
    ("https://e.com/..", "/"),
    ("https://e.com/../", "/"),
    ("https://e.com/../../a", "/a"),
    ("https://e.com", "/"),
    ("https://e.com?x", "/"),
    ("https://e.com#x", "/"),
    ("https://e.com/?x/y", "/"),
    // Slashes after the scheme, a user name and password, and the port.
    ("https:///01/\(gtin)", "/\(gtin)"),
    ("https:////e.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://01/\(gtin)", "/\(gtin)"),
    ("https://user:pass@e.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://@e.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://a@/01/\(gtin)", nil),
    ("https://a@b@e.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://a:b:c@e.com/x", "/x"),
    ("https://e.com:443/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com:/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com:65535/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com:65536/01/\(gtin)", nil),
    ("https://e.com:0000000000080/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.com:99999999999999999999/x", nil),
    ("https://e.com:8a/01/\(gtin)", nil),
    ("https://e.com:8:9/01/\(gtin)", nil),
    ("https://:80/01/\(gtin)", nil),
    ("https://e.com:80?x", "/"),
    ("https://e.com:80#x", "/"),
    // IPv6 hosts.
    ("https://[::1]/01/\(gtin)", "/01/\(gtin)"),
    ("https://[::1]:80/01/\(gtin)", "/01/\(gtin)"),
    ("https://[::1/01/\(gtin)", nil),
    ("https://[::1]x/", nil),
    ("https://[1:2:3:4:5:6:7:8]/01/\(gtin)", "/01/\(gtin)"),
    ("https://[1:2:3:4:5:6:7:8:9]/01/\(gtin)", nil),
    ("https://[1:2:3:4:5:6:7]/x", nil),
    ("https://[1:2:3:4:5:6::]/x", "/x"),
    ("https://[::ffff:1.2.3.4]/01/\(gtin)", "/01/\(gtin)"),
    ("https://[::ffff:1.2.3.256]/01/\(gtin)", nil),
    ("https://[::ffff:01.2.3.4]/01/\(gtin)", nil),
    ("https://[::ffff:1.2.3]/x", nil),
    ("https://[::ffff:1.2.3.4.5]/x", nil),
    ("https://[1:2:3:4:5:6:7:1.2.3.4]/x", nil),
    ("https://[1:2:3:4:5:6:1.2.3.4]/x", "/x"),
    ("https://[::1.2.3.4]/x", "/x"),
    ("https://[1.2.3.4]/x", nil),
    ("https://[1::2::3]/01/\(gtin)", nil),
    ("https://[:1]/01/\(gtin)", nil),
    ("https://[1:]/01/\(gtin)", nil),
    ("https://[12345::]/01/\(gtin)", nil),
    ("https://[g::]/01/\(gtin)", nil),
    ("https://[]/01/\(gtin)", nil),
    ("https://[::]/x", "/x"),
    ("https://[::%31]/x", nil),
    ("https://a[b]/01/\(gtin)", nil),
    ("https://a]b/01/\(gtin)", nil),
    ("https://[a]b]/x", nil),
    // IPv4 hosts: a domain that ends in a number must be one.
    ("https://1.2.3.4/01/\(gtin)", "/01/\(gtin)"),
    ("https://1.2.3.256/01/\(gtin)", nil),
    ("https://1.2.3.4.5/01/\(gtin)", nil),
    ("https://1.2.3.4./01/\(gtin)", "/01/\(gtin)"),
    ("https://1.2.3.4../x", "/x"),
    ("https://256/01/\(gtin)", "/01/\(gtin)"),
    ("https://4294967295/01/\(gtin)", "/01/\(gtin)"),
    ("https://4294967296/01/\(gtin)", nil),
    ("https://0x/01/\(gtin)", "/01/\(gtin)"),
    ("https://0xg/01/\(gtin)", "/01/\(gtin)"),
    ("https://08/01/\(gtin)", nil),
    ("https://07/x", "/x"),
    ("https://0/x", "/x"),
    ("https://00/x", "/x"),
    ("https://a.08/01/\(gtin)", nil),
    ("https://a.1/01/\(gtin)", nil),
    ("https://1.a/01/\(gtin)", "/01/\(gtin)"),
    ("https://e.0x1F/01/\(gtin)", nil),
    ("https://e.0X1F/x", nil),
    ("https://0x100000000/01/\(gtin)", nil),
    ("https://0xffffffff/01/\(gtin)", "/01/\(gtin)"),
    ("https://1.0x1000000/01/\(gtin)", nil),
    ("https://1.0xffffff/01/\(gtin)", "/01/\(gtin)"),
    ("https://1.2.0x10000/x", nil),
    ("https://1.2.0xffff/x", "/x"),
    ("https://1.2.3.0x100/x", nil),
    ("https://0x99999999999999999999/x", nil),
    ("https://99999999999999999999/x", nil),
    ("https://1.2.3.4.0x/x", nil),
    // Domains: percent-decoded, lowercased, and refused for a forbidden code point.
    ("https://./01/\(gtin)", "/01/\(gtin)"),
    ("https://../01/\(gtin)", "/01/\(gtin)"),
    ("https://e..com/01/\(gtin)", "/01/\(gtin)"),
    ("https://%2e/01/\(gtin)", "/01/\(gtin)"),
    ("https://%31.%32.%33.%34/x", "/x"),
    ("https://%31%2e2.3.256/x", nil),
    ("https://exa%41mple.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e%2Fx.com/01/\(gtin)", nil),
    ("https://e%25x.com/01/\(gtin)", nil),
    ("https://e%x.com/01/\(gtin)", nil),
    ("https://e%4/x", nil),
    ("https://e%00x.com/01/\(gtin)", nil),
    ("https://e%20x.com/01/\(gtin)", nil),
    ("https://e%40x.com/x", nil),
    ("https://e%3Ax.com/x", nil),
    ("https://e%5Bx.com/x", nil),
    ("https://e%7Cx.com/x", nil),
    ("https://e%7Fx.com/x", nil),
    ("https://e<x.com/01/\(gtin)", nil),
    ("https://e>x.com/01/\(gtin)", nil),
    ("https://e^x.com/01/\(gtin)", nil),
    ("https://e|x.com/01/\(gtin)", nil),
    ("https://e\u{7F}x.com/01/\(gtin)", nil),
    ("https://e{x}.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e'x.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e\"x.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e`x.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e_x.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e*x.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e!x$&'()*+,;=.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e~x.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://E.COM/01/\(gtin)", "/01/\(gtin)"),
    // Domains that need UTS 46 and that it takes.
    ("https://xn--nxasmq6b.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://XN--NXASMQ6B.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://\u{4F8B}\u{3048}.jp/01/\(gtin)", "/01/\(gtin)"),
    ("https://ex%E4mple.com/01/\(gtin)", nil),
    ("https://ex\u{FFFD}mple.com/01/\(gtin)", nil),
    ("https://ex\u{E4}mple.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://ex%C3%A4mple.com/x", "/x"),
    ("https://\u{FF11}.\u{FF12}.\u{FF13}.\u{FF14}/01/\(gtin)", "/01/\(gtin)"),
    ("https://\u{FF45}.com/01/\(gtin)", "/01/\(gtin)"),
    ("https://e\u{AD}x.com/01/\(gtin)", "/01/\(gtin)"),
    // The path's own characters, percent-encoded as Node 22 does: not "^" or "|"; "%" left as it is.
    ("https://e.com/a^b/01/\(gtin)", "/a^b/01/\(gtin)"),
    ("https://e.com/%/01/\(gtin)", "/%/01/\(gtin)"),
    ("https://e.com/%zz/01/\(gtin)", "/%zz/01/\(gtin)"),
    ("https://e.com/01/\(gtin)?q#f", "/01/\(gtin)"),
    ("https://e.com/01/\(gtin)#f/x", "/01/\(gtin)"),
    ("http://e.com/01/\(gtin)", "/01/\(gtin)"),
    ("HTTP://e.com/01/\(gtin)", "/01/\(gtin)"),
    ("hTtP://e.com/a//b/", "/a//b/"),
    ("https://e.com/\u{E9}/\u{1F600}/\u{7F}/\"<>`{}|", "/%C3%A9/%F0%9F%98%80/%7F/%22%3C%3E%60%7B%7D|"),
    ("https://e.com/a%2E%2E/b", "/a%2E%2E/b"),
]

@Test func theUrlPathIsTheOneTheWhatwgParserGives() {
    for (address, want) in pathnameCases {
        #expect(pathname(address) == want, "\(String(reflecting: address))")
    }
}

/// Domains Node 22 refuses (its `new URL` throws) that the app takes, because Unicode's IDNA tables
/// are not in the package: a soft hyphen alone (UTS 46 drops it, leaving no host), a full-width "#"
/// (mapped to "#"), a domain of non-ASCII that ends in a number (not an IPv4 address), and Punycode
/// that does not decode to a label UTS 46 allows. docs/ios.md lists this.
private let differsFromNode: [String] = [
    "https://\u{AD}/01/\(gtin)",
    "https://e\u{FF03}x.com/01/\(gtin)",
    "https://\u{4F8B}\u{3048}.123/01/\(gtin)",
    "https://xn--a.com/01/\(gtin)",
    "https://xn--.com/01/\(gtin)",
]

@Test func aDomainThatNeedsUts46IsTakenWhereThePageMayRefuseIt() {
    for address in differsFromNode {
        #expect(pathname(address) == "/01/\(gtin)", "\(String(reflecting: address)): Node throws")
        #expect(ScanCodes.readScannedCode("qr_code", address) == .code("9506000134352"), "the page says a web link")
    }
}
