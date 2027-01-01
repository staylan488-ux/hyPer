// Draws a lift on this Mac, with the app's own renderer, to look at it or hold it
// against the originals without building the app.
//
//   native/scripts/lift-shots/run.sh <lifter.bin> <lift.bin> <out folder> <shots.json> [truth.bin]
//   native/scripts/lift-shots/run.sh <lifter.bin> <lift.bin> --reel light|dark <width> <height>
//
// The second gives every frame of the rep as raw BGRA, one after the other, for a movie
// (native/scripts/lift-media.mjs).
//
// Each shot: { name, time, light, turn, tip, zoom, shiftX, shiftY, width, height, camera, against, times },
// angles in degrees from the opening view.
import CoreGraphics
import Foundation
import ImageIO
import Metal
import simd
import UniformTypeIdentifiers

struct Shot: Decodable {
  let name: String
  let time: Double
  let light: Bool
  var turn, tip, zoom, shiftX, shiftY: Float?
  var width, height: Int?
  /// A camera of its own, in place of the lift's.
  var camera: LiftFile.Header.Camera?
  /// A picture to hold it against: how far off it is, and the difference four times over.
  var against: String?
  /// Drawn this many times, a frame of the rep further each time, for what one costs once the GPU is awake.
  var times: Int?
}

func fail(_ words: String) -> Never {
  FileHandle.standardError.write((words + "\n").data(using: .utf8)!)
  exit(1)
}

let arguments = CommandLine.arguments
guard arguments.count >= 5 else { fail("usage: lift-shots <lifter.bin> <lift.bin> <out> <shots.json> [truth.bin]") }
func read(_ path: String) -> Data { (try? Data(contentsOf: URL(fileURLWithPath: path))) ?? { fail("cannot read \(path)") }() }
guard let tools = LiftWorld.Tools() else { fail("the shaders did not compile") }
guard let scene = LiftScene(device: tools.device, lifter: read(arguments[1]), movement: read(arguments[2])) else { fail("the lift could not be read") }
guard let world = LiftWorld(tools: tools, scene: scene) else { fail("no memory for the lift") }

func picture(_ shot: Shot) -> (pixels: [UInt8], width: Int, height: Int, gpu: Double) {
  let width = shot.width ?? 1440, height = shot.height ?? 1080
  let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: LiftWorld.color, width: width, height: height, mipmapped: false)
  descriptor.usage = [.renderTarget, .shaderRead]
  descriptor.storageMode = .shared
  let texture = tools.device.makeTexture(descriptor: descriptor)!
  let gaze = LiftGaze(turn: (shot.turn ?? 0) * .pi / 180, tip: (shot.tip ?? 0) * .pi / 180, zoom: shot.zoom ?? 1, shift: SIMD2(shot.shiftX ?? 0, shot.shiftY ?? 0))
  world.camera = shot.camera ?? scene.camera
  let command = tools.queue.makeCommandBuffer()!
  world.draw(shot.time, gaze, light: shot.light, into: texture, command: command)
  command.commit()
  command.waitUntilCompleted()
  if let error = command.error { fail("\(shot.name): \(error)") }
  var pixels = [UInt8](repeating: 0, count: width * height * 4)
  texture.getBytes(&pixels, bytesPerRow: width * 4, from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
  // Over the page, as the app shows it.
  let page: [Float] = shot.light ? [237, 241, 242] : [0, 0, 0]
  for at in stride(from: 0, to: pixels.count, by: 4) {
    let clear = 1 - Float(pixels[at + 3]) / 255
    for k in 0..<3 { pixels[at + k] = UInt8(min(255, Float(pixels[at + k]) + page[k] * clear + 0.5)) }
    pixels[at + 3] = 255
  }
  return (pixels, width, height, (command.gpuEndTime - command.gpuStartTime) * 1000)
}

if arguments[3] == "--reel" {
  guard arguments.count == 7, let width = Int(arguments[5]), let height = Int(arguments[6]) else { fail("--reel light|dark <width> <height>") }
  for frame in 0..<scene.frames {
    let made = picture(Shot(name: "", time: Double(frame) / scene.fps, light: arguments[4] == "light", width: width, height: height))
    FileHandle.standardOutput.write(Data(made.pixels))
  }
  exit(0)
}

print("\(scene.vertices) points, \(scene.triangles) triangles, \(scene.frames) frames, \(scene.fixes) corrections, \(scene.opens) shades, \(scene.floorShades) floor shades")

func save(_ made: (pixels: [UInt8], width: Int, height: Int, gpu: Double), _ path: String) {
  var pixels = made.pixels
  let space = CGColorSpace(name: CGColorSpace.sRGB)!
  let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue
  let image = pixels.withUnsafeMutableBytes {
    CGContext(data: $0.baseAddress, width: made.width, height: made.height, bitsPerComponent: 8, bytesPerRow: made.width * 4, space: space, bitmapInfo: info)!.makeImage()!
  }
  guard let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil) else { fail("cannot write \(path)") }
  CGImageDestinationAddImage(file, image, nil)
  CGImageDestinationFinalize(file)
}

func compare(_ made: (pixels: [UInt8], width: Int, height: Int, gpu: Double), _ path: String, light: Bool, _ out: String) {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
        image.width == made.width, image.height == made.height else { fail("cannot hold it against \(path)") }
  var truth = [UInt8](repeating: 0, count: made.pixels.count), off = truth
  let info = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.noneSkipFirst.rawValue
  truth.withUnsafeMutableBytes {
    CGContext(data: $0.baseAddress, width: made.width, height: made.height, bitsPerComponent: 8, bytesPerRow: made.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: info)!
      .draw(image, in: CGRect(x: 0, y: 0, width: made.width, height: made.height))
  }
  let page = light ? [237, 241, 242] : [0, 0, 0]
  var count = 0, sum = [0, 0, 0], apart = [0, 0, 0]
  for at in stride(from: 0, to: truth.count, by: 4) {
    let figure = (0..<3).contains { abs(Int(truth[at + $0]) - page[$0]) > 24 }
    if figure { count += 1 }
    for k in 0..<3 {
      let d = Int(made.pixels[at + k]) - Int(truth[at + k])
      if figure { sum[k] += d; apart[k] += abs(d) }
      off[at + k] = UInt8(min(255, max(0, 128 + d * 4)))
    }
  }
  let n = Double(max(1, count))
  print(String(format: "off by %.1f of 255 (red %+.1f green %+.1f blue %+.1f)", Double(apart.reduce(0, +)) / n / 3, Double(sum[2]) / n, Double(sum[1]) / n, Double(sum[0]) / n))
  save((off, made.width, made.height, 0), out)
}

if arguments.count > 5 {
  // The true points, as Blender had them: how far off the phone's are, in millimetres.
  struct Truth: Decodable { let frameNumbers: [String: Int] }
  let data = read(arguments[5])
  guard let file = LiftFile(data) else { fail("the truth could not be read") }
  let length = Int(data[4..<8].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) })
  let numbers = (try? JSONDecoder().decode(Truth.self, from: data[8..<8 + length]))?.frameNumbers ?? ["frame0": 0]
  for (name, number) in numbers.sorted(by: { $0.value < $1.value }) {
    guard let flat = file.array(name, Float.self), flat.count == scene.vertices * 3 else { print("\(name): not there"); continue }
    _ = picture(Shot(name: name, time: Double(number) / scene.fps, light: true, width: 64, height: 48))
    let off = zip(world.points, 0..<scene.vertices).map { simd_distance($0, SIMD3(flat[$1 * 3], flat[$1 * 3 + 1], flat[$1 * 3 + 2])) * 1000 }.sorted()
    print(String(format: "frame %d: half within %.2f mm, 99%% within %.2f mm, worst %.2f mm", number, off[off.count / 2], off[off.count * 99 / 100], off.last!))
  }
}

guard let shots = try? JSONDecoder().decode([Shot].self, from: read(arguments[4])) else { fail("the shots could not be read") }
try? FileManager.default.createDirectory(atPath: arguments[3], withIntermediateDirectories: true)
for shot in shots {
  if let times = shot.times {
    let each = (0..<times).map { n -> Double in
      let next = Shot(name: shot.name, time: (shot.time + Double(n) / 60).truncatingRemainder(dividingBy: scene.seconds), light: shot.light, turn: (shot.turn ?? 0) + Float(n),
                  tip: shot.tip, zoom: shot.zoom, width: shot.width, height: shot.height)
      return picture(next).gpu
    }.dropFirst(times / 3).sorted()
    print(String(format: "%@ %.2f ms a frame, %.2f at worst", shot.name, each[each.count / 2], each.last!))
    continue
  }
  let made = picture(shot)
  save(made, "\(arguments[3])/\(shot.name).png")
  print(String(format: "%@ %.2f ms", shot.name, made.gpu), terminator: shot.against == nil ? "\n" : "  ")
  if let path = shot.against { compare(made, path, light: shot.light, "\(arguments[3])/\(shot.name)-off.png") }
}
