import ImageIO
import SwiftUI
import XCTest

// From test-kit/ios. The same file in every app: what one app needs goes in its own subclass.

/// Draws screens inside the app, without tapping through it, and compares each with the picture kept in `Pictures`.
/// One launch for all of them, so forty pictures take less time than one driven test.
class Drawing: XCTestCase {
    enum Look: String, CaseIterable { case plain, dark, large, rtl }

    /// Kept pictures are written instead of compared when RECORD is set (scripts/draw.sh record).
    static let record = ProcessInfo.processInfo.environment["RECORD"] == "1"
    static let kept = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "Pictures")
    static let fresh = ProcessInfo.processInfo.environment["DRAWN"].map { URL(filePath: $0) }

    /// What the app's own root view adds to every page: its model, tint and fonts. Override it.
    @MainActor func dressed(_ page: AnyView) -> AnyView { page }

    /// `tall` shows more of a page at once, up to about 2700 points: above that the simulator draws nothing.
    /// What lies further down is scrolled to and gets pictures of its own: name-large-2, name-large-3.
    @MainActor func draw(_ name: String, looks: [Look] = Look.allCases, tall: CGFloat = 1700, @ViewBuilder _ screen: () -> some View) async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        // All looks at once: they settle in the same time as one
        let windows = looks.map { look in
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 390, height: tall)
            window.overrideUserInterfaceStyle = look == .dark ? .dark : .light
            if look == .rtl { window.semanticContentAttribute = .forceRightToLeft }
            window.rootViewController = UIHostingController(rootView: dressed(AnyView(screen()))
                .environment(\.scenePhase, .active) // pages that hide themselves when the app isn't in front
                .environment(\.dynamicTypeSize, look == .large ? .accessibility3 : .large)
                .environment(\.layoutDirection, look == .rtl ? .rightToLeft : .leftToRight)
                .transaction { $0.disablesAnimations = true })
            window.isHidden = false
            return window
        }
        defer { for w in windows { w.isHidden = true; w.rootViewController = nil } }
        // Kept once they stop changing: pictures and lists arrive a moment after the page
        try await Task.sleep(for: .milliseconds(150))
        var rest = Array(zip(looks, windows))
        for part in 1...12 {
            guard let pictures = try await still(rest.map(\.1)) else { return XCTFail("\(name): never stands still, so it can't be compared") }
            for (picture, (look, _)) in zip(pictures, rest) { check(picture, "\(name)-\(look.rawValue)" + (part > 1 ? "-\(part)" : "")) }
            rest = rest.filter { scrolled($0.1) }
            if rest.isEmpty { return }
        }
        XCTFail("\(name): too long to draw to its end")
    }

    /// The windows once nothing in them moves any more, or nil.
    @MainActor private func still(_ windows: [UIWindow]) async throws -> [Picture]? {
        var last = windows.map(shot), same = 0
        for _ in 0..<20 where same < 2 {
            for w in windows { w.endEditing(true) } // a page may put the cursor in its field a moment later, and that blinks
            try await Task.sleep(for: .milliseconds(60)); let next = windows.map(shot); same = zip(next, last).allSatisfy { $0.bytes == $1.bytes } ? same + 1 : 0; last = next
        }
        return same < 2 ? nil : last
    }

    /// Scrolls to what hasn't been drawn yet; false at the end. Only what fills the page counts: a wheel or a text field scrolls by itself.
    @MainActor private func scrolled(_ window: UIWindow) -> Bool {
        func scrolls(_ v: UIView) -> [UIScrollView] { (v as? UIScrollView).map { [$0] } ?? v.subviews.flatMap(scrolls) }
        for s in scrolls(window) where s.bounds.height > window.bounds.height / 2 && s.bounds.width > window.bounds.width / 2 {
            let edge = s.adjustedContentInset, end = (s.contentSize.height + edge.bottom - s.bounds.height).rounded(.up)
            if end - s.contentOffset.y > 1 { s.contentOffset.y = min(end, (s.contentOffset.y + s.bounds.height - edge.top - edge.bottom).rounded(.down)); return true }
        }
        return false
    }

    struct Picture { var image: UIImage, bytes: [UInt8], width: Int, height: Int }

    /// One pixel for each point: enough to see that something moved, and small to keep.
    @MainActor private func shot(_ window: UIWindow) -> Picture {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1; format.opaque = true; format.preferredRange = .standard
        return read(UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) })
    }
    @MainActor private func read(_ image: UIImage) -> Picture {
        let w = Int(image.size.width), h = Int(image.size.height)
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        bytes.withUnsafeMutableBytes { let c = CGContext(data: $0.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!; c.draw(image.cgImage!, in: CGRect(x: 0, y: 0, width: w, height: h)) }
        return Picture(image: image, bytes: bytes, width: w, height: h)
    }

    @MainActor private func check(_ p: Picture, _ name: String) {
        // An empty page is one colour. That must never become the picture to compare with
        let colours = Set(stride(from: 0, to: p.bytes.count, by: 4 * 37).map { UInt32(p.bytes[$0]) << 16 | UInt32(p.bytes[$0 + 1]) << 8 | UInt32(p.bytes[$0 + 2]) })
        guard colours.count > 12 else { return XCTFail("\(name): the page is empty") }
        let file = Self.kept.appending(path: "\(name).heic")
        if Self.record { try? FileManager.default.createDirectory(at: Self.kept, withIntermediateDirectories: true); XCTAssertNoThrow(try packed(p).write(to: file)); return }
        // Both sides go through the same compression, so an unchanged page is exactly equal
        let p = UIImage(data: packed(p)).map(read) ?? p
        guard let old = UIImage(contentsOfFile: file.path).map(read) else { save(p, name); return XCTFail("\(name): no kept picture yet. Look at it, then: scripts/draw.sh record") }
        guard old.width == p.width, old.height == p.height else { save(p, name); return XCTFail("\(name): another size") }
        if p.bytes == old.bytes { return }
        var other = 0, soft = 0, top = p.height, bottom = 0
        for i in stride(from: 0, to: p.bytes.count, by: 4) {
            let far = max(abs(Int(p.bytes[i]) - Int(old.bytes[i])), abs(Int(p.bytes[i + 1]) - Int(old.bytes[i + 1])), abs(Int(p.bytes[i + 2]) - Int(old.bytes[i + 2])))
            if far > 6 { soft += 1 }
            if far > 24 { other += 1; let y = i / 4 / p.width; top = min(top, y); bottom = max(bottom, y) }
        }
        // A few dozen pixels are the edges of letters; one changed word is more
        if other > 60 { save(p, name); XCTFail("\(name): looks different (\(other) points, between \(top) and \(bottom) from the top)") }
        else if soft * 100 > p.width * p.height { save(p, name); XCTFail("\(name): a colour changed a little over \(soft * 100 / (p.width * p.height))% of the page") }
    }
    /// About a tenth of a PNG, and the letters stay sharp enough to compare.
    @MainActor private func packed(_ p: Picture) -> Data {
        let data = NSMutableData(), to = CGImageDestinationCreateWithData(data, "public.heic" as CFString, 1, nil)!
        CGImageDestinationAddImage(to, p.image.cgImage!, [kCGImageDestinationLossyCompressionQuality: 0.6] as CFDictionary)
        XCTAssert(CGImageDestinationFinalize(to), "The picture couldn't be packed")
        return data as Data
    }
    @MainActor private func save(_ p: Picture, _ name: String) { if let folder = Self.fresh { try? p.image.pngData()?.write(to: folder.appending(path: "\(name).png")) } }
}
