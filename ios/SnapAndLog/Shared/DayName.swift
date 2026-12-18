import Foundation
import SnapLogCore

/// `dayLabel(day)` in public/app.js: "Today", "Yesterday", or the date as the phone writes a short weekday,
/// month and day ("Mon, Dec 7"). Today's heading says it, and so does the amount screen's "Add it to".
enum DayName {
    static func of(_ day: String, today: String) -> String {
        if let name = TodayDay.name(of: day, today: today) { return name }
        guard let date = Days.parseDay(day) else { return day }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }
}
