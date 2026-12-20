import Foundation

/// `localWhen` in public/app.js: a time as the phone writes a long month, the day and the time, such as
/// "December 31 at 7:00 PM". For the server's times in the free AI program's words (`{date}`).
func localWhen(_ date: Date) -> String {
    date.formatted(.dateTime.month(.wide).day().hour().minute())
}
