import UIKit
import XCTest

/// The content type of "Create a new account"'s password, in a process launched without the UI tests'
/// setting: what every build a person runs asks for, so iOS may offer a strong password. This target
/// compiles NewPassword.swift itself (ios/project.yml); the UI tests launch the app with the setting, so
/// only this test sees the value a person gets.
final class NewPasswordTests: XCTestCase {
    @MainActor
    func testANewAccountsPasswordAsksForANewPasswordWithoutTheTestSetting() {
        XCTAssertNil(ProcessInfo.processInfo.environment[NewPassword.testSetting], "this test runs without the setting")
        XCTAssertEqual(NewPassword.contentType, .newPassword)
    }
}
