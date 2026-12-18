import SnapLogCore
import Testing

// SHA256Hex against FIPS 180-4's examples (the first three rows and a million "a"s) and against Node 22's
// `crypto.createHash("sha256").update(text).digest("hex")`, which is `nonceClaim` in server/apple.js.
// The lengths 55 to 120 sit on each side of where the padding needs a second block.

private struct Row {
    let text: String
    let hex: String
}

private let rows: [Row] = [
    Row(text: "", hex: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
    Row(text: "abc", hex: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
    Row(text: "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", hex: "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"),
    Row(
        text: "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
        hex: "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1"
    ),
    Row(text: String(repeating: "a", count: 55), hex: "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"),
    Row(text: String(repeating: "a", count: 56), hex: "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"),
    Row(text: String(repeating: "a", count: 63), hex: "7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34"),
    Row(text: String(repeating: "a", count: 64), hex: "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"),
    Row(text: String(repeating: "a", count: 65), hex: "635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0"),
    Row(text: String(repeating: "a", count: 119), hex: "31eba51c313a5c08226adf18d4a359cfdfd8d2e816b13f4af952f7ea6584dcfb"),
    Row(text: String(repeating: "a", count: 120), hex: "2f3d335432c70b580af0e8e1b3674a7c020d683aa5f73aaaedfdc55af904c21c"),
    Row(text: String(repeating: "a", count: 1_000_000), hex: "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"),
    // UTF-8 of two-, three- and four-byte characters, as Node's update(text) takes a string.
    Row(text: "Zo\u{EB} \u{1F34E} caf\u{E9}", hex: "80fa605958c098c0414831f5fb6e098e5312637cedce2c0368e8bc96addab100"),
    // The nonces the server gave out (AppleAnswers).
    Row(
        text: "1796771736.vhpGPlAthwrt6hYU8tk9WSaiooXJA7-eqquT4WKhMIw.dQhGWiYxKDMyoOErgiZjxFiEGDwAclLvBqJk5-H7yBE",
        hex: ServerAnswers.appleNonceClaim
    ),
    Row(
        text: "1796771736.oLirQ-kaQ_xUzveQAx3P_KomFdll61LmAN8oC69bz-c.-cTZ86VkucnIuJ8_DGwFBz9QTr7qcGc9aYnu3ql6SNs",
        hex: ServerAnswers.deleteNonceClaim
    ),
]

@Test func theHashIsNodes() {
    for (i, row) in rows.enumerated() {
        #expect(SHA256Hex.of(row.text) == row.hex, "row \(i), \(row.text.utf8.count) bytes")
    }
}

@Test func theDigestIsThirtyTwoBytes() {
    let digest = SHA256Hex.digest(Array("abc".utf8))
    #expect(digest.count == 32)
    #expect(digest.first == 0xBA)
    #expect(digest.last == 0xAD)
}
