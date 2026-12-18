/// The requests that may use one of the account's AI uses (issue #65): `AI_USE` and the test beside it
/// in `api()` in public/app.js, `method === "POST" && AI_USE.test(url)`. After each one, answered or
/// refused, the page asks for /api/me again, so what Settings says is left is the server's. A saved
/// lookup used again (`/api/foods/lookups/<id>/use`) uses none.
public enum AIUse {
    /// A POST to exactly /api/analyze, /api/foods/lookup, /api/foods/label or
    /// /api/foods/lookups/<ASCII digits>/ask. Compared byte by byte, as JavaScript compares code units.
    public static func mayUse(method: String, path: String) -> Bool {
        guard method.utf8.elementsEqual("POST".utf8) else { return false }
        let bytes = Array(path.utf8)
        for exact in ["/api/analyze", "/api/foods/lookup", "/api/foods/label"] where bytes.elementsEqual(exact.utf8) {
            return true
        }
        let head = Array("/api/foods/lookups/".utf8)
        let tail = Array("/ask".utf8)
        guard bytes.count > head.count + tail.count,
              bytes.starts(with: head),
              bytes.reversed().starts(with: tail.reversed())
        else { return false }
        return bytes[head.count..<(bytes.count - tail.count)].allSatisfy(JS.isDigit)
    }
}
