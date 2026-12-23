import Foundation

/// Settings' "Contact support" card: `supportCard` in public/app.js, with its words. Feedback gets no
/// reply, so this is where to write for help. Requests about a person's data go to the address in the
/// privacy policy. Tested on Linux in SupportContactTests.swift; test/support-and-doctor-lines.test.js
/// compares the words with the page's.
public enum SupportContact {
    public static let title = "Contact support"
    public static let line = "For help with the app, send an email to this address:"
    public static let address = "support@snapandlog.com"
    /// Opens a new message to the address in the phone's mail app.
    public static let mailLink = URL(string: "mailto:\(address)")!
}
