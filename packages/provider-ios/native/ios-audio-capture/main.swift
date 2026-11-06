// ios-audio-capture — native helper for capturing iPhone audio (macOS).
//
// Why native: iPhone audio over USB is pulled via CoreMediaIO (the "muxed"
// video+audio device, the same one QuickTime sees). go-ios can't do this, and
// Apple's native capture (ffmpeg/AVFoundation) doesn't expose the phone out of
// the box — it needs two flags + a spinning runloop (see below).
//
// Found on hardware (macOS 26, iPhone iOS 18/26), contrary to the earlier
// assumption that "CoreMediaIO is broken on macOS 26":
//   1. BOTH flags must be set: AllowScreenCaptureDevices AND
//      AllowWirelessScreenCaptureDevices (even though the phone is on USB). The
//      first alone isn't enough — that was the missing piece.
//   2. The DAL device registers ASYNCHRONOUSLY after the flags are set, so
//      enumeration must run on a SPINNING runloop; `Thread.sleep` (no runloop)
//      never sees it.
//   3. The phone must be UNLOCKED (same condition as WDA → Auto-Lock=Never).
//   4. Output format: LPCM 48 kHz, 2 ch, 16-bit int (interleaved).
//
// Modes:
//   ios-audio-capture list                → JSON [{uniqueID,name,modelID,...}] of muxed devices
//   ios-audio-capture capture [uniqueID]   → JSON header + raw PCM on stdout (until SIGTERM)
//
// provider-ios spawns the binary (in a .app with TCC permissions — see build.sh)
// and reads stdout: first line = format header, the rest = PCM stream.

import Foundation
import AVFoundation
import CoreMediaIO

// ── CMIO: expose screen-capture devices (iPhone over USB) ──
func allowScreenCaptureDevices() {
  for sel in [kCMIOHardwarePropertyAllowScreenCaptureDevices,
              kCMIOHardwarePropertyAllowWirelessScreenCaptureDevices] {
    var addr = CMIOObjectPropertyAddress(
      mSelector: CMIOObjectPropertySelector(sel),
      mScope: CMIOObjectPropertyScope(kCMIOObjectPropertyScopeGlobal),
      mElement: CMIOObjectPropertyElement(kCMIOObjectPropertyElementMain))
    var on: UInt32 = 1
    _ = CMIOObjectSetPropertyData(CMIOObjectID(kCMIOObjectSystemObject), &addr, 0, nil, 4, &on)
  }
}

var muxedDeviceTypes: [AVCaptureDevice.DeviceType] = []
if #available(macOS 14.0, *) { muxedDeviceTypes = [.external] }

func muxedDevices() -> [AVCaptureDevice] {
  AVCaptureDevice.DiscoverySession(deviceTypes: muxedDeviceTypes, mediaType: nil, position: .unspecified)
    .devices.filter { $0.hasMediaType(.muxed) }
}

func logLine(_ s: String) { FileHandle.standardError.write(Data((s + "\n").utf8)) }

/// Waits for the DAL device to register on a spinning runloop (see point 2).
func waitForMuxed(matching uniqueID: String?, timeout: TimeInterval) -> AVCaptureDevice? {
  var found: AVCaptureDevice? = nil
  let deadline = Date().addingTimeInterval(timeout)
  let timer = Timer(timeInterval: 0.3, repeats: true) { t in
    allowScreenCaptureDevices()
    let devices = muxedDevices()
    found = uniqueID != nil ? devices.first { $0.uniqueID == uniqueID } : devices.first
    if found != nil || Date() > deadline { t.invalidate(); CFRunLoopStop(CFRunLoopGetMain()) }
  }
  RunLoop.main.add(timer, forMode: .common)
  CFRunLoopRun()
  return found
}

func cmdList() {
  allowScreenCaptureDevices()
  _ = waitForMuxed(matching: nil, timeout: 4)   // give DAL time to register
  let list = muxedDevices().map {
    ["uniqueID": $0.uniqueID, "name": $0.localizedName, "modelID": $0.modelID, "manufacturer": $0.manufacturer]
  }
  let data = (try? JSONSerialization.data(withJSONObject: list)) ?? Data("[]".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

/// Writes the format header (once) + raw PCM to stdout.
final class PCMStreamer: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
  private var headerSent = false
  private let out = FileHandle.standardOutput
  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from conn: AVCaptureConnection) {
    if !headerSent,
       let fd = CMSampleBufferGetFormatDescription(sample),
       let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fd) {
      let d = asbd.pointee
      let header: [String: Any] = [
        "sampleRate": Int(d.mSampleRate),
        "channels": Int(d.mChannelsPerFrame),
        "bits": Int(d.mBitsPerChannel),
        "float": (d.mFormatFlags & kAudioFormatFlagIsFloat) != 0,
      ]
      if let hdata = try? JSONSerialization.data(withJSONObject: header) {
        out.write(hdata); out.write(Data("\n".utf8))
      }
      headerSent = true
      logLine("[audio] format: \(header)")
    }
    guard let block = CMSampleBufferGetDataBuffer(sample) else { return }
    var length = 0
    var dataPointer: UnsafeMutablePointer<Int8>? = nil
    CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &length, dataPointerOut: &dataPointer)
    if let dataPointer = dataPointer { out.write(Data(bytes: dataPointer, count: length)) }
  }
}

func cmdCapture(uniqueID: String?) {
  allowScreenCaptureDevices()
  guard let device = waitForMuxed(matching: uniqueID, timeout: 15) else {
    logLine("[audio] no muxed device — is the phone plugged in and UNLOCKED?")
    exit(2)
  }
  logLine("[audio] device: \(device.localizedName) (\(device.uniqueID))")
  let session = AVCaptureSession()
  guard let input = try? AVCaptureDeviceInput(device: device) else {
    logLine("[audio] failed to create input (TCC permissions? device busy?)")
    exit(3)
  }
  if session.canAddInput(input) { session.addInput(input) }
  // The video output keeps the muxed stream active — without a video consumer the audio can go idle.
  let videoOut = AVCaptureVideoDataOutput()
  if session.canAddOutput(videoOut) { session.addOutput(videoOut) }
  let audioOut = AVCaptureAudioDataOutput()
  // setSampleBufferDelegate holds the delegate WEAKLY — without a strong reference
  // ARC frees the streamer right after this call and callbacks never arrive (0 buffers).
  let streamer = PCMStreamer()
  audioOut.setSampleBufferDelegate(streamer, queue: DispatchQueue(label: "mdf.ios-audio.pcm"))
  if session.canAddOutput(audioOut) { session.addOutput(audioOut) }
  session.startRunning()
  logLine("[audio] start — streaming PCM to stdout (until SIGTERM)")
  withExtendedLifetime(streamer) { CFRunLoopRun() }   // lives until the provider kills us
}

// ── CLI ──
let arguments = CommandLine.arguments
switch arguments.count > 1 ? arguments[1] : "capture" {
case "list": cmdList()
case "capture": cmdCapture(uniqueID: arguments.count > 2 ? arguments[2] : nil)
default:
  logLine("usage: ios-audio-capture [list | capture [uniqueID]]")
  exit(1)
}
