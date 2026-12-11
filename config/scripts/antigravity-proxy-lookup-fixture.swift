import CFNetwork
import Foundation
import SystemConfiguration

// This URL is passed as data to CFNetwork, never sent. The literal avoids a DNS lookup.
let target = URL(string: "https://192.0.2.1:34443/fixture/usage?read=1")!
let pacURL = URL(string: "http://127.0.0.1:34444/fixture/route.pac")!
let proxyHost = "127.0.0.1"
let proxyPort = 34445

func firstRoute(_ settings: [String: Any]) -> [String: Any] {
    let routes = CFNetworkCopyProxiesForURL(target as CFURL, settings as CFDictionary)
        .takeRetainedValue() as NSArray
    guard let first = routes.firstObject as? [String: Any] else {
        fatalError("No first route from CFNetwork")
    }
    return first
}

let manual = firstRoute([
    kSCPropNetProxiesHTTPSEnable as String: 1,
    kSCPropNetProxiesHTTPSProxy as String: proxyHost,
    kSCPropNetProxiesHTTPSPort as String: proxyPort
])
let manualType = manual[kCFProxyTypeKey as String] as? String
precondition(manualType == kCFProxyTypeHTTP as String || manualType == kCFProxyTypeHTTPS as String)
precondition(manual[kCFProxyHostNameKey as String] as? String == proxyHost)
precondition(manual[kCFProxyPortNumberKey as String] as? Int == proxyPort)
print("CFNetwork supplied an ordered manual proxy route for the exact fixture URL")

let pac = firstRoute([
    kSCPropNetProxiesProxyAutoConfigEnable as String: 1,
    kSCPropNetProxiesProxyAutoConfigURLString as String: pacURL.absoluteString
])
precondition(pac[kCFProxyTypeKey as String] as? String == kCFProxyTypeAutoConfigurationURL as String)
precondition(pac[kCFProxyAutoConfigurationURLKey as String] as? URL == pacURL)
precondition(pac[kCFProxyHostNameKey as String] == nil)
precondition(pac[kCFProxyPortNumberKey as String] == nil)
print("CFNetwork returned a PAC URL descriptor rather than a route; no PAC was downloaded or evaluated")
