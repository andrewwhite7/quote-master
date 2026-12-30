import Foundation
import Capacitor
import ProximityReader
import UIKit

@objc(TapToPayNativePlugin)
public class TapToPayNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TapToPayNativePlugin"
    public let jsName = "TapToPayNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "showHowToTap", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
    ]

    @objc func isSupported(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let phone = UIDevice.current.userInterfaceIdiom == .phone
            call.resolve(["supported": phone])
        }
    }

    @objc func showHowToTap(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard #available(iOS 18.0, *) else {
                call.resolve(["shown": false])
                return
            }
            Task { @MainActor in
                do {
                    let discovery = ProximityReaderDiscovery()
                    let content = try await discovery.content(for: .payment(.howToTap))
                    guard var top = self.bridge?.viewController else {
                        call.resolve(["shown": false])
                        return
                    }
                    while let presented = top.presentedViewController { top = presented }
                    try await discovery.presentContent(content, from: top)
                    call.resolve(["shown": true])
                } catch {
                    call.resolve(["shown": false])
                }
            }
        }
    }
}
