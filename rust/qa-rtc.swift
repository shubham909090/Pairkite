import Cocoa
import WebKit
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let root = URL(fileURLWithPath:CommandLine.arguments[1])
func file(_ name:String)->URL {root.appendingPathComponent(name)}
final class Messages:NSObject,WKScriptMessageHandler {
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
        let data=Data((message.body as! String).utf8)
        let obj=try! JSONSerialization.jsonObject(with:data) as! [String:Any]
        try! data.write(to:file(obj["suspend"] != nil ? "suspend" : obj["description"] == nil ? "wk.done" : "wk.sdp"),options:.atomic)
    }
}
let config=WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
if #available(macOS 14, *) {config.preferences.inactiveSchedulingPolicy = .none}
config.userContentController.add(Messages(),name:"result")
let view=WKWebView(frame:.zero,configuration:config)
view.loadHTMLString("<script>"+(try String(contentsOf:file("wk.js"),encoding:.utf8))+"</script>",baseURL:URL(string:"https://fixture.invalid/"))
var sent=false
let timer=Timer.scheduledTimer(withTimeInterval:0.05,repeats:true){_ in
    if sent || view.isLoading {return}
    if let data=try? String(contentsOf:file("electron.sdp"),encoding:.utf8){
        sent=true
        view.evaluateJavaScript("void window.accept((\(data)).description)") {_,err in if err != nil {exit(2)}}
    }
}
DispatchQueue.main.asyncAfter(deadline:.now()+35){exit(3)}
app.run()
