// swift-tools-version: 5.9
import Foundation
import PackageDescription

let useLocalXCFramework = ProcessInfo.processInfo.environment["INTERLEAF_LOCAL_XCFRAMEWORK"] == "1"
let releaseVersion = "0.7.4"
let releaseChecksum = "66ef35cd80e6afa632f6455281a07472ec5c2e97219cbfe1fea1717f0b210ef4"

let ffiTarget: Target = useLocalXCFramework
    ? .binaryTarget(
        name: "InterleafCoreFFI",
        path: "packages/swift/InterleafCore.xcframework"
    )
    : .binaryTarget(
        name: "InterleafCoreFFI",
        url: "https://github.com/dpshde/interleaf/releases/download/v\(releaseVersion)/InterleafCore.xcframework.zip",
        checksum: releaseChecksum
    )

let package = Package(
    name: "InterleafCore",
    platforms: [
        .iOS(.v16),
        .macOS(.v13),
    ],
    products: [
        .library(
            name: "InterleafCore",
            targets: ["InterleafCore"]
        ),
    ],
    targets: [
        ffiTarget,
        .target(
            name: "InterleafCore",
            dependencies: ["InterleafCoreFFI"],
            path: "packages/swift/Sources/InterleafCore"
        ),
        .testTarget(
            name: "InterleafCoreTests",
            dependencies: ["InterleafCore"],
            path: "packages/swift/Tests/InterleafCoreTests"
        ),
    ]
)
