/// The few JavaScript regular expressions the page's `itemGrams` reads a portion with, matched as
/// JavaScript matches them with the `i` flag and without `u` (ECMA-262, RegExp pattern semantics), over
/// the text's UTF-16 code units, as JavaScript sees a string. Written as a tree beside each pattern's
/// source (`Again.Pattern`), so the two can be read side by side.
///
/// What the flags make of each piece, and why `NSRegularExpression` (ICU, Unicode-aware) is not used:
/// - A letter in the pattern matches only itself in either ASCII case. Without `u`, the case-folding
///   (`Canonicalize`) maps no character outside ASCII to one inside it, so neither the long s (U+017F)
///   nor the Kelvin sign (U+212A) is an "s" or a "k".
/// - `\d` is the ASCII digits only; `\s` is JavaScript's white space and line ends (`JS.isSpace`: the
///   no-break space and U+FEFF are, U+180E and U+200B are not); `\b` is a change between a word character
///   (`[A-Za-z0-9_]`, nothing more without `u`) and anything else, the text's ends counting as non-word.
/// - A quantifier is greedy and gives back one at a time, and an alternative is tried in order, so a
///   capture holds what JavaScript's would.
struct JSRegExp: Sendable {
    let root: Node

    init(_ nodes: Node...) {
        root = .seq(nodes)
    }

    /// A piece of a pattern.
    indirect enum Node: Sendable {
        /// Characters, each matched as the `i` flag matches it: an ASCII letter in either case (write it
        /// lower case), anything else only itself.
        case text(String)
        /// One character of the class.
        case one(CharacterClass)
        /// `c*` (`atLeast: 0`) or `c+` (`atLeast: 1`) of one class, greedy.
        case many(CharacterClass, atLeast: Int)
        /// `(?:x)?`, greedy: with x first, then without.
        case optional(Node)
        /// `a|b|...`, in order.
        case alt([Node])
        /// One after another.
        case seq([Node])
        /// `( ... )`, capture `n` (from 1).
        case capture(Int, Node)
        /// `^`, with no `m` flag: the start of the text.
        case start
        /// `$`, with no `m` flag: the end of the text.
        case end
        /// `\b`.
        case boundary
    }

    enum CharacterClass: Sendable {
        /// `\d`
        case digit
        /// `\s`
        case space
        /// `[a-z]` with the `i` flag: A to Z and a to z, nothing else.
        case letter
        /// `[...]` of these characters, none a letter.
        case these(String)

        func has(_ u: UInt16) -> Bool {
            switch self {
            case .digit: return u >= 0x30 && u <= 0x39
            case .space: return Unicode.Scalar(u).map(JS.isSpace) ?? false
            case .letter: return (u >= 0x41 && u <= 0x5A) || (u >= 0x61 && u <= 0x7A)
            case .these(let set): return set.utf16.contains(u)
            }
        }
    }

    /// A match: where it starts and ends, and each capture's text, nil for one that took no part.
    struct Match {
        let range: Range<Int>
        let captures: [String?]

        subscript(_ n: Int) -> String? { captures[n] }
    }

    /// `re.exec(text)` for a pattern without the `g` flag: the first match, trying each start in turn.
    func exec(_ text: [UInt16]) -> Match? {
        exec(text, from: 0)
    }

    /// `re.test(text)`.
    func test(_ text: [UInt16]) -> Bool {
        exec(text) != nil
    }

    /// `[...text.matchAll(re)]` for a pattern with the `g` flag: each match from where the last ended, one
    /// further on after an empty match.
    func matchAll(_ text: [UInt16]) -> [Match] {
        var found: [Match] = []
        var from = 0
        while from <= text.count, let m = exec(text, from: from) {
            found.append(m)
            from = m.range.isEmpty ? m.range.upperBound + 1 : m.range.upperBound
        }
        return found
    }

    private func exec(_ text: [UInt16], from: Int) -> Match? {
        let run = Run(text, captures: root.captureCount)
        for start in from...text.count {
            var end = start
            if run.match(root, start, { end = $0; return true }) {
                let captures = run.captures.map { range in range.map { String(decoding: text[$0], as: UTF16.self) } }
                return Match(range: start..<end, captures: [nil] + captures)
            }
            run.clear()
        }
        return nil
    }

    /// One attempt to match: the text and the captures so far. Each node calls `then` with where it ended,
    /// and tries its next way only when `then` fails, which is how JavaScript backtracks.
    private final class Run {
        let text: [UInt16]
        var captures: [Range<Int>?]

        init(_ text: [UInt16], captures: Int) {
            self.text = text
            self.captures = Array(repeating: nil, count: captures)
        }

        func clear() {
            for i in captures.indices { captures[i] = nil }
        }

        func match(_ node: Node, _ i: Int, _ then: (Int) -> Bool) -> Bool {
            switch node {
            case .text(let chars):
                var j = i
                for c in chars.utf16 {
                    guard j < text.count, Self.same(text[j], c) else { return false }
                    j += 1
                }
                return then(j)
            case .one(let set):
                guard i < text.count, set.has(text[i]) else { return false }
                return then(i + 1)
            case .many(let set, let least):
                var j = i
                while j < text.count, set.has(text[j]) { j += 1 }
                while j - i >= least {
                    if then(j) { return true }
                    j -= 1
                }
                return false
            case .optional(let inner):
                return match(inner, i, then) || then(i)
            case .alt(let ways):
                for way in ways where match(way, i, then) { return true }
                return false
            case .seq(let nodes):
                return seq(nodes[...], i, then)
            case .capture(let n, let inner):
                // Set for what follows, and put back as it was when what follows fails.
                return match(inner, i) { j in
                    let held = self.captures[n - 1]
                    self.captures[n - 1] = i..<j
                    if then(j) { return true }
                    self.captures[n - 1] = held
                    return false
                }
            case .start:
                return i == 0 && then(i)
            case .end:
                return i == text.count && then(i)
            case .boundary:
                return isWord(i - 1) != isWord(i) && then(i)
            }
        }

        private func seq(_ nodes: ArraySlice<Node>, _ i: Int, _ then: (Int) -> Bool) -> Bool {
            guard let first = nodes.first else { return then(i) }
            return match(first, i) { j in self.seq(nodes.dropFirst(), j, then) }
        }

        /// `IsWordChar`: one of `[A-Za-z0-9_]`; before the start and past the end, not.
        private func isWord(_ i: Int) -> Bool {
            guard i >= 0, i < text.count else { return false }
            let u = text[i]
            return CharacterClass.letter.has(u) || CharacterClass.digit.has(u) || u == 0x5F
        }

        /// A text character against a pattern one, as the `i` flag without `u` compares them: the pattern's
        /// lower-case ASCII letter matches it in either case, and anything else matches only itself.
        private static func same(_ u: UInt16, _ c: UInt16) -> Bool {
            if u == c { return true }
            return c >= 0x61 && c <= 0x7A && u == c - 0x20
        }
    }
}

extension JSRegExp.Node {
    /// The highest capture number in the node.
    var captureCount: Int {
        switch self {
        case .text, .one, .many, .start, .end, .boundary: return 0
        case .optional(let inner): return inner.captureCount
        case .alt(let nodes), .seq(let nodes): return nodes.map(\.captureCount).max() ?? 0
        case .capture(let n, let inner): return max(n, inner.captureCount)
        }
    }
}
