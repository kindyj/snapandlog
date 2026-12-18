import Foundation
import SnapLogCore

extension APIClient {
    /// The launch-environment variable that points a Debug build at another server, such as the UI
    /// tests' stand-in: an http or https address with nothing after the host and port. A Release build
    /// never reads it.
    static let baseURLSetting = "SNAPLOG_BASE_URL"

    /// The launch-environment variable that gives a Debug build its session's token, so a UI test can
    /// start signed in (or, with "", signed out) without the Keychain. A Release build never reads it.
    static let tokenSetting = "SNAPLOG_TOKEN"

    /// The client the app uses: https://snapandlog.com (in a Debug build, the address in
    /// SNAPLOG_BASE_URL when the launch environment has one), the version this build says it is,
    /// URLSession, and the Keychain (in a Debug build, the token in SNAPLOG_TOKEN when the launch
    /// environment has one). The version is MARKETING_VERSION in project.yml; without one the server
    /// answers every request 400, naming the header, so the fault shows in the first test run.
    static func live(bundle: Bundle = .main, environment: [String: String] = ProcessInfo.processInfo.environment) -> APIClient {
        APIClient(
            baseURL: baseURL(environment),
            appVersion: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
            transport: URLSessionTransport(session: URLSessionTransport.makeSession()),
            tokens: tokenStore(environment)
        )
    }

    private static func baseURL(_ environment: [String: String]) -> URL {
        #if DEBUG
        if let text = environment[baseURLSetting] {
            // A wrong address stops the app rather than sending a test's requests to the live site.
            guard let url = debugBaseURL(text) else {
                fatalError("\(baseURLSetting) must be an http or https address with nothing after the host and port: \(text)")
            }
            return url
        }
        #endif
        return liveBaseURL
    }

    private static func tokenStore(_ environment: [String: String]) -> any TokenStore {
        #if DEBUG
        if let token = environment[tokenSetting] {
            return LaunchTokenStore(token.isEmpty ? nil : token)
        }
        #endif
        return SignOutKeepingStore(tokens: KeychainTokenStore(), mark: DefaultsSignOutMark())
    }
}
