import StoreKit
import UIKit

/// The App Store's own review sheet. The page decides when Muster has seen
/// real use and asks; this keeps to once in four months whatever the page
/// says, and iOS itself decides whether the sheet shows (at most three times
/// a year). Nothing comes back: the app never learns whether a review was left.
@MainActor
enum StoreReview {
    private static let key = "reviewAskedAt"
    private static let gap: TimeInterval = 120 * 24 * 60 * 60

    static func ask(from controller: UIViewController) {
        let now = Date().timeIntervalSince1970
        guard now - UserDefaults.standard.double(forKey: key) >= gap,
              controller.presentedViewController == nil,
              let scene = controller.view.window?.windowScene else { return }
        UserDefaults.standard.set(now, forKey: key)
        AppStore.requestReview(in: scene)
    }
}
