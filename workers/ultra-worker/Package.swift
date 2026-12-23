// swift-tools-version: 6.2
// Builds ultra-worker, the Parakeet Ultra process (Sources/main.swift). src/ultra.ts builds it in release mode the
// first time a version of these sources is needed, with the versions in Package.resolved.
import PackageDescription

let package = Package(
    name: "ultra-worker",
    platforms: [.macOS(.v14)],
    dependencies: [
        // No traits: FluidAudio's speech synthesis, speaker and text normalisation parts aren't used.
        .package(url: "https://github.com/FluidInference/FluidAudio", exact: "0.18.8", traits: [])
    ],
    targets: [
        .executableTarget(name: "ultra-worker", dependencies: ["FluidAudio"], path: "Sources")
    ],
    // FluidAudio's C++ parts need it from the root package too.
    cxxLanguageStandard: .cxx17
)
