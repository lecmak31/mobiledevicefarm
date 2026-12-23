// ios-screen-capture — the iPhone's own H.264 screen stream over USB (macOS).
//
// The same CoreMediaIO "QuickTime" path Vysor uses: no app on the phone. The
// phone encodes in hardware; we pass the AVCC samples through untouched, so the
// browser decodes them with WebCodecs (`description` = avcC).
//
// Starting AND stopping a capture switches the phone's USB configuration — the
// go-ios tunnel and WDA drop. So the provider runs this ONCE per phone and keeps
// it running (notes/en/ios-preview-cmio.md).
//
// stdout frames: [type u8][len u32 BE][pts u64 BE µs][payload]
//   1 = config  payload = JSON {codec,width,height,description(base64 avcC)}
//   2 = keyframe, 3 = delta   payload = AVCC sample (length-prefixed NAL units)
// stderr: log lines.

import Foundation
import AVFoundation
import CoreMediaIO

func allowScreenCaptureDevices() {
  for sel in [kCMIOHardwarePropertyAllowScreenCaptureDevices, kCMIOHardwarePropertyAllowWirelessScreenCaptureDevices] {
    var addr = CMIOObjectPropertyAddress(mSelector: CMIOObjectPropertySelector(sel),
      mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
      mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
    var on: UInt32 = 1
    _ = CMIOObjectSetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, 4, &on)
  }
}
func logLine(_ s: String) { FileHandle.standardError.write(Data(("[video] " + s + "\n").utf8)) }

func waitForDevice(uniqueID: String?, timeout: TimeInterval) -> AVCaptureDevice? {
  var found: AVCaptureDevice?
  let deadline = Date().addingTimeInterval(timeout)
  let timer = Timer(timeInterval: 0.3, repeats: true) { t in
    allowScreenCaptureDevices()
    let devices = AVCaptureDevice.DiscoverySession(deviceTypes: [.external], mediaType: nil, position: .unspecified)
      .devices.filter { $0.hasMediaType(.muxed) }
    found = uniqueID != nil ? devices.first { $0.uniqueID == uniqueID } : devices.first
    if found != nil || Date() > deadline { t.invalidate(); CFRunLoopStop(CFRunLoopGetMain()) }
  }
  RunLoop.main.add(timer, forMode: .common)
  CFRunLoopRun()
  return found
}

final class Streamer: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  private let out = FileHandle.standardOutput
  private var lastFormat: CMFormatDescription?
  private var started = false
  private(set) var frames = 0

  private func write(_ type: UInt8, _ pts: UInt64, _ payload: Data) {
    var header = Data([type])
    var len = UInt32(payload.count).bigEndian
    var p = pts.bigEndian
    header.append(Data(bytes: &len, count: 4))
    header.append(Data(bytes: &p, count: 8))
    out.write(header + payload)
  }

  private func sendConfig(_ fd: CMFormatDescription, _ pts: UInt64) -> Bool {
    guard CMFormatDescriptionGetMediaSubType(fd) == kCMVideoCodecType_H264,
          let ext = CMFormatDescriptionGetExtension(fd, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any],
          let avcC = ext["avcC"] as? Data, avcC.count >= 4 else {
      logLine("unexpected format (not H.264 with avcC)")
      return false
    }
    let d = CMVideoFormatDescriptionGetDimensions(fd)
    let codec = String(format: "avc1.%02X%02X%02X", avcC[1], avcC[2], avcC[3])
    let json: [String: Any] = ["codec": codec, "width": Int(d.width), "height": Int(d.height), "description": avcC.base64EncodedString()]
    guard let data = try? JSONSerialization.data(withJSONObject: json) else { return false }
    write(1, pts, data)
    logLine("config \(codec) \(d.width)x\(d.height)")
    return true
  }

  func captureOutput(_ o: AVCaptureOutput, didOutput s: CMSampleBuffer, from c: AVCaptureConnection) {
    guard let fd = CMSampleBufferGetFormatDescription(s), let block = CMSampleBufferGetDataBuffer(s) else { return }
    let ptsTime = CMSampleBufferGetPresentationTimeStamp(s)
    let pts = UInt64(max(0, CMTimeGetSeconds(ptsTime) * 1_000_000))
    if lastFormat == nil || !CMFormatDescriptionEqual(fd, otherFormatDescription: lastFormat!) {
      guard sendConfig(fd, pts) else { return }
      lastFormat = fd
    }
    var key = true
    if let att = CMSampleBufferGetSampleAttachmentsArray(s, createIfNecessary: false) as? [[CFString: Any]], let a = att.first {
      key = (a[kCMSampleAttachmentKey_NotSync] as? Bool) != true
    }
    var length = 0
    var ptr: UnsafeMutablePointer<Int8>?
    guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &ptr) == noErr,
          let p = ptr else { return }
    write(key ? 2 : 3, pts, Data(bytes: p, count: length))
    frames += 1
    if !started { started = true; logLine("first frame") }
  }
}

let args = CommandLine.arguments
let uniqueID = args.count > 1 && !args[1].isEmpty ? args[1] : nil
allowScreenCaptureDevices()
guard let device = waitForDevice(uniqueID: uniqueID, timeout: 20) else {
  logLine("no muxed device — is the phone plugged in, trusted and UNLOCKED?")
  exit(2)
}
logLine("device: \(device.localizedName) (\(device.uniqueID))")
let session = AVCaptureSession()
guard let input = try? AVCaptureDeviceInput(device: device) else { logLine("cannot open device (TCC camera? busy?)"); exit(3) }
session.addInput(input)
let output = AVCaptureVideoDataOutput()
output.videoSettings = [:]           // the device's native format: H.264, no conversion
output.alwaysDiscardsLateVideoFrames = true
let streamer = Streamer()
output.setSampleBufferDelegate(streamer, queue: DispatchQueue(label: "mdf.ios-screen"))
session.addOutput(output)
NotificationCenter.default.addObserver(forName: .AVCaptureSessionRuntimeError, object: session, queue: nil) { n in
  logLine("runtime error: \(String(describing: n.userInfo))"); exit(4)
}
NotificationCenter.default.addObserver(forName: .AVCaptureDeviceWasDisconnected, object: device, queue: nil) { _ in
  logLine("device disconnected"); exit(5)
}
signal(SIGPIPE, SIG_IGN)
session.startRunning()
logLine("capturing")
// After a replug macOS can hand out a stale device that opens fine but never
// delivers a frame. Exit, and the provider starts a fresh capture.
var lastCount = -1
let watchdog = Timer(timeInterval: 10, repeats: true) { _ in
  if streamer.frames == lastCount { logLine("no frames for 10 s — stale device, exiting"); exit(6) }
  lastCount = streamer.frames
}
RunLoop.main.add(watchdog, forMode: .common)
withExtendedLifetime(streamer) { CFRunLoopRun() }
