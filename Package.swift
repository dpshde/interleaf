// swift-tools-version: 5.9
import Foundation
import PackageDescription

let useLocalXCFramework = ProcessInfo.processInfo.environment["INTERLEAF_LOCAL_XCFRAMEWORK"] == "1"
let releaseVersion = "0.16.0"
let releaseChecksum = "073aac96392e79b44ca55750b98dd7d85469825fcfd42f974197d31b9dcf71a7"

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
