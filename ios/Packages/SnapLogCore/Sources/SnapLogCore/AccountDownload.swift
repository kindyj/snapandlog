import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// One of the two downloads of Settings' "Your data" card (#31, C9): `viewSettings` and `startDownload` in
/// public/app.js, and GET /api/export and GET /api/export/photos in server/export-routes.js. The page asks
/// with a HEAD first, because a link that gets an error saves the error as a file; the app reads the
/// GET's own answer, so it sends no HEAD, and a refusal is said in the page's words (`refusal`).
/// Tested on Linux in AccountDownloadTests.swift.
public enum AccountDownload: CaseIterable, Hashable, Sendable {
    /// The JSON file. Never limited, but one at a time.
    case data
    /// The ZIP of the meal photos: one at a time, and 3 in a UTC day, finished or not.
    case photos

    public static let title = "Your data"

    public var request: APIRequest {
        .get(self == .data ? "/api/export" : "/api/export/photos")
    }

    public var button: String {
        self == .data ? "Download my data" : "Download my photos"
    }

    public var note: String {
        self == .data
            ? "A file of your meals and foods, weigh-ins, goal settings, saved barcodes and AI use."
            : "A ZIP file with each meal photo as a picture. It can be big, so use Wi-Fi."
    }

    // What the app says and the page does not: in a browser, the browser shows a download under way, stops
    // it and keeps its file.

    public var underWay: String {
        self == .data ? "Downloading your data…" : "Downloading your photos…"
    }

    public static let stop = "Stop the download"

    /// Opens the share sheet again for a file downloaded and not saved yet.
    public var save: String {
        self == .data ? "Save or share your data file" : "Save or share your photos file"
    }

    /// Said while it is under way, above `stop`. The server counts a photos download when it starts
    /// (`takeDownload` in server/export.js), and gives the place back only when it fails itself before the
    /// first byte. test/export-app.test.js pins the 3.
    public var stopNote: String? {
        self == .data ? nil : "If you stop it, or it is cut off, it still counts as one of today's 3 photo downloads."
    }

    /// The answer ended before the file did, or the connection was lost part-way: nothing was kept.
    public var cutOff: String {
        self == .data
            ? "The download was cut off before it finished, so nothing was kept. Try again."
            : "The download was cut off before it finished, so nothing was kept. It still counts as one of today's 3 photo downloads. Try again."
    }

    /// iOS could not write the file.
    public static let notWritten = "The file could not be saved on this phone. Check that the phone has free space, then try again."

    /// `DOWNLOAD_BUSY`: the server is already sending this one, to this phone or a browser.
    public var busy: String {
        self == .data
            ? "Your data is already being prepared. Wait for that download to finish."
            : "Your photos are already being prepared. Wait for that download to finish."
    }

    /// What is said when the download fails, in the words of `startDownload`; nil when nothing is: it was
    /// stopped, the session ended, or the app is too old, each of which has a screen of its own.
    /// `when` writes the time today's photo downloads start again, as the phone writes a weekday and a time.
    ///
    /// The one answer the page has no words for is a 503 to the photos, whose HEAD never gives it: the
    /// photos' storage did not answer, and the server's sentence says to try later.
    public func refusal(_ error: any Error, now: Date, when: (Date) -> String) -> String? {
        switch error {
        case is StaleAnswer, is CancellationError:
            return nil
        case DownloadFailure.cutOff:
            return cutOff
        case DownloadFailure.notWritten:
            return Self.notWritten
        case let failure as APIError:
            switch failure.kind {
            case .notSignedIn, .appTooOld:
                return nil
            case .noConnection:
                return failure.message
            case .tooMany:
                guard let wait = failure.retryAfter, wait > 0 else { return busy }
                let again = when(now.addingTimeInterval(TimeInterval(wait)))
                return "You have used today's photo downloads. You can download them again after \(again). Your data download is not limited."
            case .tooLarge:
                return "There are too many photos for one download."
            case .unavailable where self == .photos:
                return "Your photos could not be fetched just now. Please try again in a few minutes."
            default:
                return Self.failed
            }
        default:
            return Self.failed
        }
    }

    static let failed = "Something went wrong on the server. Try again."

    /// The name of the file an answer is; nil when it is not one.
    public static func fileName(_ response: HTTPURLResponse) -> String? {
        guard (200..<300).contains(response.statusCode) else { return nil }
        return fileName(response.value(forHTTPHeaderField: "Content-Disposition"))
    }

    /// Whether the server had begun to send a file.
    public static func isFile(_ response: HTTPURLResponse) -> Bool {
        fileName(response) != nil
    }

    /// The file name in a Content-Disposition as the server writes it (`start` in server/export.js):
    /// `attachment; filename="snapandlog-export-2026-12-22.json"`. Nil for anything else, and for a name
    /// that is not letters, digits, "-", "_" and "." after a letter or digit, so no answer can name a
    /// place outside the download's own folder.
    public static func fileName(_ disposition: String?) -> String? {
        let before = "attachment; filename=\""
        guard let disposition, disposition.hasPrefix(before), disposition.hasSuffix("\"") else { return nil }
        let name = disposition.dropFirst(before.count).dropLast()
        func plain(_ byte: UInt8) -> Bool {
            switch byte {
            case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "0")...UInt8(ascii: "9"):
                return true
            default:
                return false
            }
        }
        guard let first = name.utf8.first, plain(first), name.utf8.count <= 100,
              name.utf8.allSatisfy({ plain($0) || $0 == UInt8(ascii: "-") || $0 == UInt8(ascii: "_") || $0 == UInt8(ascii: ".") })
        else { return nil }
        return String(name)
    }

    /// Whether the file has the end the server writes last. A download that breaks part-way should fail as
    /// a request, but the answer passes through Cloudflare and carries no length, so its end is checked
    /// too: a part of a file is never offered as the whole.
    ///
    /// - The JSON ends in the one line feed in it (JSON writes any other as `\n`).
    /// - The ZIP ends in its end record (22 bytes, no comment), which says where the list of files
    ///   before it starts and how long it is: together they are the file's length.
    public func isWhole(_ file: URL) throws -> Bool {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        let length = try handle.seekToEnd()
        let wanted: UInt64 = self == .data ? 2 : 22
        guard length >= wanted else { return false }
        try handle.seek(toOffset: length - wanted)
        let end = [UInt8](try handle.read(upToCount: Int(wanted)) ?? Data())
        guard end.count == Int(wanted) else { return false }
        switch self {
        case .data:
            return end == [UInt8(ascii: "}"), UInt8(ascii: "\n")]
        case .photos:
            func number(_ at: Int) -> UInt64 {
                (0..<4).reduce(0) { $0 | UInt64(end[at + $1]) << (8 * UInt64($1)) }
            }
            return Array(end[0..<4]) == [0x50, 0x4B, 0x05, 0x06] && end[20] == 0 && end[21] == 0
                && number(12) + number(16) + wanted == length
        }
    }
}

/// Why a download has no file though the server refused nothing.
public enum DownloadFailure: Error, Equatable, Sendable {
    /// The file has no end (`AccountDownload.isWhole`), or the connection was lost while it was coming.
    case cutOff
    /// The phone could not write it: no space left, most likely.
    case notWritten
}
