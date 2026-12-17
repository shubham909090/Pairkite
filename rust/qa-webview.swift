// A nonpersistent WKWebView. The fixture receives no desktop or file access.
import Cocoa
import WebKit

final class Harness: NSObject, WKScriptMessageHandler {
    var output: FileHandle!
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let message = m.body as? String else { exit(2) }
        if message.hasPrefix("clip:"),let clip=Data(base64Encoded:String(message.dropFirst(5))) {
            do {try clip.write(to:URL(fileURLWithPath:CommandLine.arguments[3]),options:.withoutOverwriting)}
            catch {exit(6)}
            return
        }
        if message.hasPrefix("done:") {
            print(message)
            exit(0)
        }
        guard let data = Data(base64Encoded: message) else {
            print("WebView error", message)
            exit(1)
        }
        output.write(data)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let harness = Harness()
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
if #available(macOS 14, *) {config.preferences.inactiveSchedulingPolicy = .none}
config.userContentController.add(harness, name: "result")
let view = WKWebView(frame: NSRect(x:0,y:0,width:800,height:600),configuration:config)
let file = CommandLine.arguments[2]
guard !FileManager.default.fileExists(atPath:file),
      FileManager.default.createFile(atPath:file,contents:nil,attributes:[.posixPermissions:0o600]),
      let handle = FileHandle(forWritingAtPath:file) else {exit(3)}
harness.output = handle
let js = try String(contentsOfFile:CommandLine.arguments[1], encoding:.utf8)
view.loadHTMLString("<canvas width=960 height=540></canvas><script>"+js+"</script>", baseURL: URL(string:"https://fixture.invalid/"))
var busy=false
let pulse=Timer.scheduledTimer(withTimeInterval:1.0/12.0,repeats:true){_ in
    if busy {return}
    busy=true
    view.evaluateJavaScript("window.dispatchEvent(new Event('zoop-frame'))"){_,_ in busy=false}
}
DispatchQueue.main.asyncAfter(deadline:.now()+60) { print("fixture timeout");exit(4) }
app.run()
