import Foundation
import UIKit

/// The content type of "Create a new account"'s password: `.newPassword`, as the page's
/// `autocomplete="new-password"`, so iOS may offer a strong password ("Use Strong Password?"), as Safari
/// does on the page.
///
/// A Debug build launched with `SNAPLOG_TEST_NO_STRONG_PASSWORD`, as every UI test launches it
/// (`launchApp`), asks for `.password` instead, as the sign-in half does. iOS puts that sheet over the form
/// when it chooses, as late as after the first key typed, and the keys typed meanwhile are lost: a test
/// cannot wait for something that may never come. What iOS offers is seen on a phone only (docs/ios.md).
/// Marked `@MainActor`, as the app's code is by default, because SnapAndLogTests compiles this file
/// with no default isolation (NewPasswordTests).
@MainActor
enum NewPassword {
    static let testSetting = "SNAPLOG_TEST_NO_STRONG_PASSWORD"

    static let contentType: UITextContentType = {
        #if DEBUG
        if ProcessInfo.processInfo.environment[testSetting] != nil { return .password }
        #endif
        return .newPassword
    }()
}
