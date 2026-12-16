// A second, native process with one identifiable, harmless action. Its stdout
// is the independent oracle: an accessibility delivery report isn't a click.
import AppKit

final class Receiver: NSObject {
    var count = 0
    @objc func apply(_ sender: NSButton) {
        count += 1
        sender.title = "Applied \(count)"
        emit("applied \(count)")
    }
}

func emit(_ value: String) {
    FileHandle.standardOutput.write(Data((value + "\n").utf8))
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect: NSRect(x: 80, y: 90, width: 310, height: 120),
                      styleMask: [.titled, .closable], backing: .buffered, defer: false)
window.title = "Pairkite Companion " + CommandLine.arguments[1]
let receiver = Receiver()
let button = NSButton(title: "QA Confirm", target: receiver, action: #selector(Receiver.apply(_:)))
button.frame = NSRect(x: 65, y: 38, width: 180, height: 42)
window.contentView?.addSubview(button)
window.makeKeyAndOrderFront(nil)
DispatchQueue.main.async { emit("ready") }
FileHandle.standardInput.readabilityHandler = { _ in DispatchQueue.main.async { app.terminate(nil) } }
app.run()
