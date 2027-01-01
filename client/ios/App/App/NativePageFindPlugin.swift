import Capacitor
import WebKit

@objc(NativePageFindPlugin)
public class NativePageFindPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativePageFindPlugin"
    public let jsName = "NativePageFind"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentFind", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissFind", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "findNext", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "findPrevious", returnType: CAPPluginReturnPromise),
    ]

    @objc func getCapabilities(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard #available(iOS 16.0, *), let webView = self.bridge?.webView else {
                call.resolve(["supported": false, "provider": "unsupported"])
                return
            }
            webView.isFindInteractionEnabled = true
            call.resolve(["supported": webView.findInteraction != nil, "provider": "ios-wkwebview"])
        }
    }

    @objc func presentFind(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard #available(iOS 16.0, *), let webView = self.bridge?.webView else {
                call.reject("Page search requires iOS 16 or later.")
                return
            }
            webView.isFindInteractionEnabled = true
            guard let interaction = webView.findInteraction else {
                call.reject("Page search is unavailable.")
                return
            }
            interaction.presentFindNavigator(showingReplace: false)
            call.resolve()
        }
    }

    @objc func dismissFind(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if #available(iOS 16.0, *), let interaction = self.bridge?.webView?.findInteraction {
                interaction.dismissFindNavigator()
            }
            call.resolve()
        }
    }

    @objc func findNext(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if #available(iOS 16.0, *), let interaction = self.bridge?.webView?.findInteraction {
                interaction.findNext()
            }
            call.resolve()
        }
    }

    @objc func findPrevious(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if #available(iOS 16.0, *), let interaction = self.bridge?.webView?.findInteraction {
                interaction.findPrevious()
            }
            call.resolve()
        }
    }
}

class NativePageFindBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativePageFindPlugin())
    }
}
