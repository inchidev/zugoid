// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "portal-host",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "zugoid-portal-host", targets: ["PortalHost"]),
    ],
    targets: [
        .executableTarget(name: "PortalHost", path: "Sources/PortalHost"),
        .testTarget(name: "PortalHostTests", dependencies: ["PortalHost"], path: "Tests/PortalHostTests"),
    ]
)
