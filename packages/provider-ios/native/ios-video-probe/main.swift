import Foundation
import AVFoundation
import CoreMediaIO

func allow() {
  for sel in [kCMIOHardwarePropertyAllowScreenCaptureDevices, kCMIOHardwarePropertyAllowWirelessScreenCaptureDevices] {
    var addr = CMIOObjectPropertyAddress(mSelector: CMIOObjectPropertySelector(sel), mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal), mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
    var on: UInt32 = 1
    _ = CMIOObjectSetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, 4, &on)
  }
}
func log(_ s: String) { print(s); fflush(stdout) }
func fourcc(_ v: FourCharCode) -> String { String(bytes: [24,16,8,0].map { UInt8((v >> $0) & 0xff) }, encoding: .ascii) ?? "\(v)" }

let mode = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "native"
let seconds = CommandLine.arguments.count > 2 ? Double(CommandLine.arguments[2])! : 10
var device: AVCaptureDevice?
let deadline = Date().addingTimeInterval(15)
let t0 = Date()
let timer = Timer(timeInterval: 0.3, repeats: true) { t in
  allow()
  device = AVCaptureDevice.DiscoverySession(deviceTypes: [.external], mediaType: nil, position: .unspecified).devices.first { $0.hasMediaType(.muxed) }
  if device != nil || Date() > deadline { t.invalidate(); CFRunLoopStop(CFRunLoopGetMain()) }
}
RunLoop.main.add(timer, forMode: .common); CFRunLoopRun()
guard let dev = device else { log("NO_DEVICE (odblokowany? zaufany?)"); exit(2) }
log("device: \(dev.localizedName) model=\(dev.modelID) found_after=\(String(format: "%.1f", Date().timeIntervalSince(t0)))s")
for f in dev.formats { let d = CMVideoFormatDescriptionGetDimensions(f.formatDescription); log("  format: \(fourcc(CMFormatDescriptionGetMediaSubType(f.formatDescription))) \(d.width)x\(d.height) media=\(fourcc(CMFormatDescriptionGetMediaType(f.formatDescription))) fps=\(f.videoSupportedFrameRateRanges.map{"\($0.minFrameRate)-\($0.maxFrameRate)"})") }

final class Counter: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  var frames = 0, bytes = 0, keyframes = 0, first: Date?, lastLog = Date(), described = false, dropped = 0
  func captureOutput(_ o: AVCaptureOutput, didOutput s: CMSampleBuffer, from c: AVCaptureConnection) {
    if first == nil { first = Date() }
    frames += 1
    if let fd = CMSampleBufferGetFormatDescription(s), !described {
      described = true
      let d = CMVideoFormatDescriptionGetDimensions(fd)
      log("FIRST_FRAME subtype=\(fourcc(CMFormatDescriptionGetMediaSubType(fd))) \(d.width)x\(d.height) compressed=\(CMSampleBufferGetDataBuffer(s) != nil && CMSampleBufferGetImageBuffer(s) == nil)")
    }
    if let b = CMSampleBufferGetDataBuffer(s) { bytes += CMBlockBufferGetDataLength(b) }
    if let att = CMSampleBufferGetSampleAttachmentsArray(s, createIfNecessary: false) as? [[CFString: Any]], let a = att.first {
      if (a[kCMSampleAttachmentKey_NotSync] as? Bool) != true { keyframes += 1 }
    }
  }
  func captureOutput(_ o: AVCaptureOutput, didDrop s: CMSampleBuffer, from c: AVCaptureConnection) { dropped += 1 }
}
let session = AVCaptureSession()
guard let input = try? AVCaptureDeviceInput(device: dev) else { log("NO_INPUT (TCC kamera?)"); exit(3) }
session.addInput(input)
let out = AVCaptureVideoDataOutput()
out.alwaysDiscardsLateVideoFrames = true
if mode == "native" { out.videoSettings = [:] }  // device's native format, no conversion
let counter = Counter()
out.setSampleBufferDelegate(counter, queue: DispatchQueue(label: "probe"))
session.addOutput(out)
log("videoSettings=\(String(describing: out.videoSettings ?? [:]))")
session.startRunning()
let tStart = Date()
let tick = Timer(timeInterval: 1, repeats: true) { t in
  let el = Date().timeIntervalSince(tStart)
  log(String(format: "t=%.0fs frames=%d dropped=%d", el, counter.frames, counter.dropped))
  if el >= seconds { t.invalidate(); CFRunLoopStop(CFRunLoopGetMain()) }
}
RunLoop.main.add(tick, forMode: .common); CFRunLoopRun()
session.stopRunning()
let span = counter.first.map { Date().timeIntervalSince($0) } ?? 0
log(String(format: "RESULT mode=%@ frames=%d avg_fps=%.1f keyframes=%d bytes=%d (%.0f kB/s) first_frame_after_start=%@", mode, counter.frames, span > 0 ? Double(counter.frames)/span : 0, counter.keyframes, counter.bytes, span > 0 ? Double(counter.bytes)/span/1024 : 0, counter.first.map { String(format: "%.2fs", $0.timeIntervalSince(tStart)) } ?? "none"))
