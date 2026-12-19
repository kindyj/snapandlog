extension JS {
    /// `Math.min(a, b)`: NaN when either is NaN, and -0 below +0. Swift's `min` gives back its first
    /// argument for a NaN in the second, and either zero for the two zeros.
    public static func min(_ a: Double, _ b: Double) -> Double {
        if a.isNaN || b.isNaN { return .nan }
        if a == 0 && b == 0 { return a.sign == .minus ? a : b }
        return a < b ? a : b
    }

    /// `Math.max(a, b)`: NaN when either is NaN, and +0 above -0, so `Math.max(0, -0)` is 0 where
    /// Swift's `max(0, -0)` is -0.
    public static func max(_ a: Double, _ b: Double) -> Double {
        if a.isNaN || b.isNaN { return .nan }
        if a == 0 && b == 0 { return a.sign == .plus ? a : b }
        return a > b ? a : b
    }
}
