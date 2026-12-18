import Foundation
import SnapLogCore
import Testing

// `localDay`, `parseDay` and `shiftDay` from public/app.js. No JavaScript test covers them, so every
// row was read from Node 22 running the page's own functions with TZ set to the row's zone. Rows a
// person could make are first; the odd ones after show the page's behaviour is kept where it is odd.

/// `[day, zone, parseDay(day).getTime() (nil for an Invalid Date), localDay(parseDay(day)),
/// shiftDay(day, 1), shiftDay(day, -1)]`.
private let parseCases: [(day: String, zone: String, ms: Int?, local: String, next: String, previous: String)] = [
    ("2026-12-07", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07", "UTC", 1796601600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07", "Asia/Tokyo", 1796569200000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07", "Asia/Kolkata", 1796581800000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07", "America/St_Johns", 1796614200000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07", "Pacific/Apia", 1796554800000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07", "America/Sao_Paulo", 1796612400000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2024-02-29", "America/New_York", 1709182800000, "2024-02-29", "2024-03-01", "2024-02-28"),
    // A month or day past its end rolls over.
    ("2026-02-30", "America/New_York", 1772427600000, "2026-03-02", "2026-03-03", "2026-03-01"),
    ("2026-13-01", "America/New_York", 1798779600000, "2027-01-01", "2027-01-02", "2026-12-31"),
    ("2026-00-10", "America/New_York", 1765342800000, "2025-12-10", "2025-12-11", "2025-12-09"),
    ("2026-12-00", "America/New_York", 1796014800000, "2026-11-30", "2026-12-01", "2026-11-29"),
    ("2026-12-32", "America/New_York", 1798779600000, "2027-01-01", "2027-01-02", "2026-12-31"),
    ("2023-02-29", "America/New_York", 1677646800000, "2023-03-01", "2023-03-02", "2023-02-28"),
    // The Date constructor's years 0 to 99 are 1900 to 1999.
    ("0026-12-07", "America/New_York", -1359140400000, "1926-12-07", "1926-12-08", "1926-12-06"),
    ("0026-12-07", "UTC", -1359158400000, "1926-12-07", "1926-12-08", "1926-12-06"),
    ("0099-01-01", "America/New_York", 915166800000, "1999-01-01", "1999-01-02", "1998-12-31"),
    ("0100-01-01", "America/New_York", -59011441438000, "100-01-01", "100-01-02", "99-12-31"),
    ("0000-01-01", "America/New_York", -2208970800000, "1900-01-01", "1900-01-02", "1899-12-31"),
    ("99.9-1-1", "America/New_York", 915166800000, "1999-01-01", "1999-01-02", "1998-12-31"),
    // A missing part is undefined: no date.
    ("-0001", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("2026-12", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("2026", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    // Each part is read with Number: extra parts are ignored, a fraction is cut, an empty part is 0.
    ("2026-12-07-5", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07.9", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12--1", "America/New_York", 1796014800000, "2026-11-30", "2026-12-01", "2026-11-29"),
    ("+2026-+12-+7", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    (" 2026 -12- 7 ", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("\u{A0}2026\u{3000}-12-07", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-12-07\u{A}", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("\u{180E}2026-12-07", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("0x7EA-0xC-0x7", "America/New_York", 1796619600000, "2026-12-07", "2026-12-08", "2026-12-06"),
    ("2026-1e1-1", "America/New_York", 1790827200000, "2026-10-01", "2026-10-02", "2026-09-30"),
    ("2026-12-.5e1", "America/New_York", 1796446800000, "2026-12-05", "2026-12-06", "2026-12-04"),
    ("2026-12-.", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("Infinity-1-1", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("2026-12-x", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    // Past what a Date holds (100,000,000 days from 1970, as a UTC moment) or V8's limits.
    ("1000000-1-1", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("275760-09-14", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("275760-09-13", "UTC", 8640000000000000, "275760-09-13", "NaN-NaN-NaN", "275760-09-12"),
    ("275760-09-13", "Asia/Tokyo", 8639999967600000, "275760-09-13", "NaN-NaN-NaN", "275760-09-12"),
    ("275760-09-13", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("2026-10000001-1", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    ("2026-12-1e10", "America/New_York", nil, "NaN-NaN-NaN", "NaN-NaN-NaN", "NaN-NaN-NaN"),
    // Clocks: New York kept local mean time (-4:56:02) until noon on 1883-11-18; Samoa skipped
    // 2011-12-30, so it is the 31st there; Sao Paulo's clocks went from 00:00 to 01:00 on 2018-11-04.
    ("1883-11-18", "America/New_York", -2717694238000, "1883-11-18", "1883-11-19", "1883-11-17"),
    ("2011-12-30", "UTC", 1325203200000, "2011-12-30", "2011-12-31", "2011-12-29"),
    ("2011-12-30", "Pacific/Apia", 1325239200000, "2011-12-31", "2012-01-01", "2011-12-31"),
    ("2018-11-04", "America/Sao_Paulo", 1541300400000, "2018-11-04", "2018-11-05", "2018-11-03"),
]

/// `[day, n, zone, shiftDay(day, n)]`.
private let shiftCases: [(day: String, n: Int, zone: String, shifted: String)] = [
    ("2026-12-07", 1, "America/New_York", "2026-12-08"),
    ("2026-12-07", -1, "America/New_York", "2026-12-06"),
    ("2026-12-31", 1, "America/New_York", "2027-01-01"),
    ("2027-01-01", -1, "America/New_York", "2026-12-31"),
    ("2026-03-01", -1, "America/New_York", "2026-02-28"),
    ("2024-03-01", -1, "America/New_York", "2024-02-29"),
    ("2024-02-28", 1, "America/New_York", "2024-02-29"),
    ("2100-02-28", 1, "America/New_York", "2100-03-01"),
    ("2000-02-28", 1, "America/New_York", "2000-02-29"),
    ("2026-12-07", 365, "America/New_York", "2027-12-07"),
    ("2026-12-07", -36500, "America/New_York", "1927-01-01"),
    ("2026-12-07", 0, "America/New_York", "2026-12-07"),
    ("2000-01-01", -1, "America/New_York", "1999-12-31"),
    ("2026-03-08", 1, "America/New_York", "2026-03-09"),
    ("2026-11-01", 1, "America/New_York", "2026-11-02"),
    ("2018-11-03", 1, "America/Sao_Paulo", "2018-11-04"),
    ("2018-11-05", -1, "America/Sao_Paulo", "2018-11-04"),
    // The odd ones.
    ("2026-12-07", 1000000000, "America/New_York", "NaN-NaN-NaN"),
    ("2026-02-30", 0, "America/New_York", "2026-03-02"),
    ("2026-12", 1, "America/New_York", "NaN-NaN-NaN"),
    ("2011-12-29", 1, "UTC", "2011-12-30"),
    ("2011-12-29", 1, "Pacific/Apia", "2011-12-31"),
    // Going back from Samoa's 2011-12-31 lands on the skipped 30th, which is the 31st: it never moves.
    ("2011-12-31", -1, "Pacific/Apia", "2011-12-31"),
    ("2011-12-30", 0, "Pacific/Apia", "2011-12-31"),
    ("275760-09-12", 1, "UTC", "275760-09-13"),
    ("275760-09-12", 1, "America/New_York", "NaN-NaN-NaN"),
]

/// `[t, zone, localDay(new Date(t))]`.
private let instantCases: [(ms: Int, zone: String, day: String)] = [
    (0, "UTC", "1970-01-01"),
    (0, "America/New_York", "1969-12-31"),
    (-1, "UTC", "1969-12-31"),
    (-1, "Asia/Tokyo", "1970-01-01"),
    (1796619599999, "America/New_York", "2026-12-06"),
    (1796619600000, "America/New_York", "2026-12-07"),
    (1796569199999, "Asia/Tokyo", "2026-12-06"),
    (1796569200000, "Asia/Tokyo", "2026-12-07"),
    (1796581800000, "Asia/Kolkata", "2026-12-07"),
    (1796581799999, "Asia/Kolkata", "2026-12-06"),
    (1782876600000, "America/New_York", "2026-06-30"),
    (1782876600000, "America/St_Johns", "2026-07-01"),
    (1325239199999, "Pacific/Apia", "2011-12-29"),
    (1325239200000, "Pacific/Apia", "2011-12-31"),
    (8640000000000000, "UTC", "275760-09-13"),
    (8640000000000000, "America/New_York", "275760-09-12"),
    (-2177452800000, "America/New_York", "1900-12-31"),
    (-62198755200000, "UTC", "-1-01-01"),
]

private func zone(_ name: String) throws -> TimeZone {
    try #require(TimeZone(identifier: name), "no time zone \(name) here")
}

private func date(ms: Int) -> Date { Date(timeIntervalSince1970: Double(ms) / 1000) }

@Test func parseDayIsLocalMidnightAsThePageReadsIt() throws {
    for row in parseCases {
        let tz = try zone(row.zone)
        let parsed = Days.parseDay(row.day, in: tz)
        let ms = parsed.map { Int(($0.timeIntervalSince1970 * 1000).rounded()) }
        #expect(ms == row.ms, "parseDay(\(String(reflecting: row.day))) in \(row.zone)")
        let local = parsed.map { Days.localDay($0, in: tz) } ?? Days.invalid
        #expect(local == row.local, "localDay(parseDay(\(String(reflecting: row.day)))) in \(row.zone)")
        #expect(Days.shiftDay(row.day, 1, in: tz) == row.next, "shiftDay(\(String(reflecting: row.day)), 1) in \(row.zone)")
        #expect(Days.shiftDay(row.day, -1, in: tz) == row.previous, "shiftDay(\(String(reflecting: row.day)), -1) in \(row.zone)")
    }
}

@Test func shiftDayMovesByWholeDaysOnTheLocalCalendar() throws {
    for row in shiftCases {
        let tz = try zone(row.zone)
        #expect(Days.shiftDay(row.day, row.n, in: tz) == row.shifted, "shiftDay(\(row.day), \(row.n)) in \(row.zone)")
    }
}

@Test func localDayIsTheDateOnTheLocalClock() throws {
    for row in instantCases {
        let tz = try zone(row.zone)
        #expect(Days.localDay(date(ms: row.ms), in: tz) == row.day, "localDay(new Date(\(row.ms))) in \(row.zone)")
    }
    // 10^16 ms, past the 8.64 * 10^15 a Date holds.
    let utc = try zone("UTC")
    #expect(Days.localDay(Date(timeIntervalSince1970: 1e13), in: utc) == Days.invalid)
}

@Test func theCalendarIsGregorianWhateverThePhoneIsSetTo() throws {
    // 1582-10-04 was followed by 1582-10-15 in the Julian-to-Gregorian change; JavaScript, and so
    // the page, counts Gregorian days straight through it.
    let utc = try zone("UTC")
    #expect(Days.shiftDay("1582-10-04", 1, in: utc) == "1582-10-05")
    #expect(Days.shiftDay("1600-02-28", 1, in: utc) == "1600-02-29")
    #expect(Days.shiftDay("1700-02-28", 1, in: utc) == "1700-03-01")
}
