import Foundation

/// A day as the app names it, "YYYY-MM-DD" in the phone's own time zone (a meal's day is the phone's
/// local date; the server never works it out), and the arithmetic on it from public/app.js:
/// `localDay`, `parseDay` and `shiftDay`.
///
/// Like the page, these go through a JavaScript Date at local midnight, so they give the page's
/// answers where those are odd too. A part that is not a number, or a missing part, gives no date
/// ("NaN-NaN-NaN" from `shiftDay`); a month or day past its end rolls over ("2026-02-30" is March 2);
/// a year from 0 to 99 is 1900 to 1999; and in a zone that skipped a whole day (Samoa skipped
/// 2011-12-30) that day is the next one. The calendar is always the Gregorian one, whatever
/// calendar the phone is set to, as JavaScript's is. Formatting a day for people is not here: that
/// belongs to the app, which formats dates with the phone's own settings.
public enum Days {
    /// What `localDay` writes for a date JavaScript cannot hold, and so what `shiftDay` gives for a
    /// day it cannot read.
    public static let invalid = "NaN-NaN-NaN"

    /// `localDay(d)`: the day `date` falls on in `timeZone`.
    public static func localDay(_ date: Date, in timeZone: TimeZone = .current) -> String {
        guard let t = JSDate.timeValue(date) else { return invalid }
        return localDay(ms: t, timeZone)
    }

    /// `parseDay(day)`: the start of the day, local midnight in `timeZone`, or, where midnight was
    /// skipped by a change of clocks, the first time after it. Nil where JavaScript has no date.
    public static func parseDay(_ day: String, in timeZone: TimeZone = .current) -> Date? {
        JSDate.parseDay(day, timeZone).map { Date(timeIntervalSince1970: Double($0) / 1000) }
    }

    /// `shiftDay(day, n)`: the day `n` days after `day` (before it when `n` is negative).
    public static func shiftDay(_ day: String, _ n: Int, in timeZone: TimeZone = .current) -> String {
        guard let t = JSDate.parseDay(day, timeZone) else { return invalid }
        // `d.setDate(d.getDate() + n)`: the same local time of day, on the date n days on.
        let local = t + JSDate.offset(at: t, timeZone)
        let days = JSDate.floorDiv(local, JSDate.msPerDay)
        let timeOfDay = local - days * JSDate.msPerDay
        let date = JSDate.civil(fromDays: days)
        guard let shiftedDay = JSDate.makeDay(year: Double(date.year), month: Double(date.month - 1), date: Double(date.day) + Double(n)),
              let shifted = JSDate.fromLocal(shiftedDay * Double(JSDate.msPerDay) + Double(timeOfDay), timeZone)
        else { return invalid }
        return localDay(ms: shifted, timeZone)
    }

    static func localDay(ms t: Int, _ timeZone: TimeZone) -> String {
        let local = t + JSDate.offset(at: t, timeZone)
        let date = JSDate.civil(fromDays: JSDate.floorDiv(local, JSDate.msPerDay))
        func twoDigits(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }
        return "\(date.year)-\(twoDigits(date.month))-\(twoDigits(date.day))"
    }
}

/// The parts of JavaScript's Date (ECMA-262, with V8's limits) the ports need. A time is whole
/// milliseconds since 1970 UTC, as in JavaScript; a local time is the same count on the local clock.
enum JSDate {
    static let msPerDay = 86_400_000
    /// The furthest a JavaScript Date reaches either side of 1970: 100,000,000 days.
    static let maxTime = 8_640_000_000_000_000

    /// A Foundation date as the JavaScript Date of the same moment: whole milliseconds, nil past
    /// JavaScript's range. A Date counts seconds in a Double, so a moment made from a count of
    /// milliseconds can come back a hair under it (…599999.9998); the nearest millisecond is that
    /// count, where cutting toward zero, as TimeClip does to a fraction, would be the one before.
    static func timeValue(_ date: Date) -> Int? {
        let ms = (date.timeIntervalSince1970 * 1000).rounded()
        guard ms.isFinite, abs(ms) <= Double(maxTime) else { return nil }
        return Int(ms)
    }

    /// LocalTZA(t, true): the zone's offset from UTC at the moment t, in milliseconds.
    static func offset(at t: Int, _ timeZone: TimeZone) -> Int {
        timeZone.secondsFromGMT(for: Date(timeIntervalSince1970: Double(t) / 1000)) * 1000
    }

    /// UTC(local): the moment a local clock time names. ECMA-262 reads it with the offset in force
    /// before any change of the clocks there: a time that happens twice is the first, and a time that
    /// is skipped lands as far past the change as it was past the skipped start.
    static func utc(_ local: Int, _ timeZone: TimeZone) -> Int {
        let nearby = [local - msPerDay, local, local + msPerDay].map { offset(at: $0, timeZone) }
        let readings = Set(nearby).map { local - $0 }.filter { local - $0 == offset(at: $0, timeZone) }
        if let first = readings.min() { return first }
        // Skipped: read it with the offset before the change. Read with the larger offset after the
        // change, the time falls just before the change, where that earlier offset is in force.
        return local - offset(at: local - nearby.max()!, timeZone)
    }

    /// A local time as a JavaScript Date holds it: UTC(local) then TimeClip; nil when it is past the
    /// range (V8 refuses a local time more than a month past it before asking the zone).
    static func fromLocal(_ local: Double, _ timeZone: TimeZone) -> Int? {
        guard local.isFinite, abs(local) <= Double(maxTime + msPerDay) else { return nil }
        let t = utc(Int(local), timeZone)
        return abs(t) <= maxTime ? t : nil
    }

    /// MakeDay(year, month, date) as V8 has it: the day number since 1970, with month 0 as January
    /// and a month or date past its end rolling over. Nil (NaN) for a year past a million either way,
    /// a month past ten million, or a date that is not finite. The parts count as whole numbers,
    /// toward zero.
    static func makeDay(year: Double, month: Double, date: Double) -> Double? {
        guard year >= -1_000_000, year <= 1_000_000, month >= -10_000_000, month <= 10_000_000, date.isFinite
        else { return nil }
        var y = Int(year.rounded(.towardZero))
        var m = Int(month.rounded(.towardZero))
        y += m / 12
        m %= 12
        if m < 0 {
            m += 12
            y -= 1
        }
        return Double(daysFromCivil(year: y, month: m + 1, day: 1) - 1) + date.rounded(.towardZero)
    }

    /// `parseDay(day)`: `new Date(y, m - 1, d)` from the parts between the dashes, each read with
    /// `Number`; a missing part is undefined, which makes the date NaN.
    static func parseDay(_ day: String, _ timeZone: TimeZone) -> Int? {
        let parts = day.unicodeScalars.split(separator: "-", omittingEmptySubsequences: false)
            .map { JS.number(String(Substring($0))) }
        guard let y = parts.first else { return nil }
        let m = parts.count > 1 ? parts[1] : .nan
        let d = parts.count > 2 ? parts[2] : .nan
        // The Date constructor takes a year from 0 to 99 as 1900 to 1999.
        var year = y
        if !y.isNaN {
            let whole = y.rounded(.towardZero)
            if whole >= 0 && whole <= 99 { year = 1900 + whole }
        }
        guard let dayNumber = makeDay(year: year, month: m - 1, date: d) else { return nil }
        return fromLocal(dayNumber * Double(msPerDay), timeZone)
    }

    /// Days since 1970-01-01 of a date in the Gregorian calendar, carried back before 1582 as
    /// JavaScript does (Howard Hinnant's days_from_civil).
    static func daysFromCivil(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yearOfEra = y - era * 400
        let shiftedMonth = month > 2 ? month - 3 : month + 9
        let dayOfYear = (153 * shiftedMonth + 2) / 5 + day - 1
        let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
        return era * 146_097 + dayOfEra - 719_468
    }

    /// The Gregorian date of a day number since 1970-01-01 (Howard Hinnant's civil_from_days).
    static func civil(fromDays days: Int) -> (year: Int, month: Int, day: Int) {
        let z = days + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let dayOfEra = z - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1460 + dayOfEra / 36524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let shiftedMonth = (5 * dayOfYear + 2) / 153
        let day = dayOfYear - (153 * shiftedMonth + 2) / 5 + 1
        let month = shiftedMonth < 10 ? shiftedMonth + 3 : shiftedMonth - 9
        return (yearOfEra + era * 400 + (month <= 2 ? 1 : 0), month, day)
    }

    /// a / b rounded down, for a time before 1970.
    static func floorDiv(_ a: Int, _ b: Int) -> Int {
        let q = a / b
        return a % b != 0 && (a < 0) != (b < 0) ? q - 1 : q
    }
}
