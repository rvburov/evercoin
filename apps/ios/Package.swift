// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "EvercoinDomain",
    platforms: [.iOS(.v17), .macOS(.v13)],
    targets: [
        .target(name: "EvercoinDomain", path: "Evercoin/Domain"),
        .testTarget(name: "EvercoinTests", dependencies: ["EvercoinDomain"], path: "EvercoinTests")
    ]
)
