// swift-tools-version: 6.2
// The iPhone app's pure logic, ported from the website's public/app.js and the server's code (server/) so the
// app gives the same answers. It imports Foundation only, so `swift test` runs on Linux, in
// .github/workflows/ios-core.yml. docs/ios.md says what goes here and what stays in the app target.
import PackageDescription

let package = Package(
    name: "SnapLogCore",
    // The app's lowest iOS (docs/ios.md). Linux ignores it.
    platforms: [.iOS(.v26)],
    products: [
        .library(name: "SnapLogCore", targets: ["SnapLogCore"]),
    ],
    targets: [
        .target(name: "SnapLogCore"),
        // Answers/ is the server's account and config answers, copied as a folder (ServerAnswers.fromFile).
        .testTarget(name: "SnapLogCoreTests", dependencies: ["SnapLogCore"], resources: [.copy("Answers")]),
    ]
)
