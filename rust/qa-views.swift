// Real, offscreen WebKit and AppKit views driven only by fixture commands.
// No global enumeration, synthetic OS events, real browser profile or web navigation.
import Cocoa
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let root = URL(fileURLWithPath:CommandLine.arguments[1])
let native = CommandLine.arguments.contains("--native")
let field = NSTextField(string:"Ready")
let button = NSButton(title:"Count",target:nil,action:nil)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
if #available(macOS 14, *) { config.preferences.inactiveSchedulingPolicy = .none }
let web = (native ? [] : ["w-1","w-2"]).map { name in
    let w = WKWebView(frame:NSRect(x:0,y:0,width:480,height:360), configuration:config)
    w.loadHTMLString("<input aria-label='Address' value='\(name)'><button onclick='this.textContent=Number(this.textContent)+1'>0</button>",baseURL:nil)
    return w
}
let surfaces:[NSView] = native ? [field] : web
let windows = surfaces.map { (v:NSView) in
    let win = NSWindow(contentRect:NSRect(x:0,y:0,width:480,height:360), styleMask:.titled,backing:.buffered,defer:true)
    win.contentView = v
    return win
}
let nativeDir=root.appendingPathComponent("native")
let pid=ProcessInfo.processInfo.processIdentifier
func number(_ name:String)->Int {
    Int((try? String(contentsOf:nativeDir.appendingPathComponent(name), encoding:.utf8)) ?? "0") ?? 0
}
var seq = 0
var ready = false
var focused = 1
var clicks = 0
var commands = 0
let fm = FileManager.default

func serve(_ f:URL){
    let req = (try! String(contentsOf:f,encoding:.utf8)).split(separator:" ").map(String.init)
    try! fm.removeItem(at:f)
    commands+=1
    if native {try! String(commands).write(to:root.appendingPathComponent("commands"),atomically:true,encoding:.utf8)}
    func answer(_ data:Any) {
        let encoded=try! JSONSerialization.data(withJSONObject:["ok":true,"data":data])
        try! encoded.write(to:f.deletingPathExtension().appendingPathExtension("reply"),options:.atomic)
    }
    let mode=(try? String(contentsOf:root.appendingPathComponent("mode"),encoding:.utf8)) ?? ""
    if req[0]=="list-windows" {
        let rows:[[String:Any]]=(1...3).map { n in
            ["id":"w-\(n)","app_name":n==3 ? "Notes" : "Safari",
             "title":mode=="prompt" ? "Windows Security" : "Fixture \(n)",
             "pid":(n==3 ? number("ready") : Int(pid))+(mode=="changed" ? 100 : 0),
             "focused":mode=="blur" ? false : (mode=="double" ? n<=2 : n==focused)]
        }
        answer(rows)
        return
    }
    if req[0]=="open-system-surface" {
        answer(["window":["id":"w-4","pid":pid,"app_name":"FixturePanel"]])
        return
    }
    if req.contains("--surface=notification-center") {
        precondition(req[0]=="snapshot")
        let panel:[String:Any]=["id":"w-4","pid":mode=="changed" ? pid+1 : pid]
        let data:[String:Any]=["snapshot_id":"panel_4","window":panel,"app":"FixturePanel","complete":true,"tree":["role":"button","name":"Expand","ref_id":"@panel_4:e1"]]
        answer(data)
        return
    }
    if req[0]=="stats" {answer(["commands":commands+number("commands"),"clicks":clicks]);return}
    let target = req.last(where:{$0.hasPrefix("--window-id=")}) ?? "w-1"
    let n = Int(target.suffix(1))!
    if req[0]=="focus-window" {focused=n;answer([:]);return}
    if req[0]=="press" {
        precondition(n==focused && req[1]=="ctrl+l")
        web[n-1].evaluateJavaScript("document.querySelector('input').focus(); true"){_,err in
            precondition(err==nil)
            answer(["disposition":["delivery":"sent"]])
        }
        return
    }
    if req[0]=="click" {
        precondition(req[1].hasPrefix("@fixture1"))
        clicks+=1
        web[0].evaluateJavaScript("document.querySelector('button').click(); true"){_,err in
            precondition(err==nil)
            answer(["disposition":["delivery":"sent"]])
        }
        return
    }
    precondition(req[0]=="snapshot")
    seq+=1
    let sid = "fixture\(n)_\(seq)"
    func snapshot(_ name:String,_ value:String){
        let tree:[String:Any] = ["role":"button","name":name,"value":value,"ref_id":"@\(sid):e1"]
        let thin = mode=="thin" || mode=="transient"
        if mode=="transient" { try! fm.removeItem(at:root.appendingPathComponent("mode")) }
        let selected:[String:Any] = mode=="secret" ? ["role":"AXSecureTextField","value":"fixture-secret","ref_id":"@\(sid):e1"] :
            thin ? ["role":"toolbar","name":"Toolbar"] : tree
        let data:[String:Any]=["snapshot_id":sid,"window":["id":"w-\(n)"],"complete": !thin,"tree":selected]
        answer(data)
    }
    precondition(native == (n==3))
    if n==3 {snapshot(field.stringValue,button.title);return}
    web[n-1].evaluateJavaScript("[document.querySelector('input').getAttribute('aria-label'),document.querySelector('button').textContent,document.activeElement.tagName]"){r,err in
        let a=r as! [String]
        snapshot(a[0]+" Ready",a[1]+" "+a[2])
    }
}
let timer=Timer.scheduledTimer(withTimeInterval:0.002,repeats:true){_ in
    if !ready {
        if web.contains(where:{$0.isLoading}) {return}
        ready=true
        try! String(pid).write(to:root.appendingPathComponent("ready"),atomically:true,encoding:.utf8)
    }
    for f in (try? fm.contentsOfDirectory(at:root,includingPropertiesForKeys:nil)) ?? [] where f.pathExtension=="req" {serve(f)}
}
DispatchQueue.main.asyncAfter(deadline:.now()+90) {exit(1)}
app.run()
