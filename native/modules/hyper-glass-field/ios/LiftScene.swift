import Foundation
import Metal
import simd

/// A lift as the phone plays it: the lifter every lift shares, and what this one adds to them, baked
/// from the Blender scenes (docs/exercise-demos.md). Little-endian: `HYL1`, the length of a JSON
/// header, the header, then every array in one raw deflate stream.
struct LiftFile {
  struct Header: Decodable {
    struct Array: Decodable { let offset, count, components: Int; let type: String }
    struct Disc: Decodable { let node: Int; let center, axis: [Float]; let radius, halfWidth: Float }
    struct Part: Decodable {
      let name, material: String
      let firstIndex, indexCount, firstVertex, vertexCount: Int
      let blend: String?
      let disc: Disc?
    }
    struct Floor: Decodable { let width, height: Int; let minX, minY, maxX, maxY: Float }
    struct Camera: Decodable { let eye, target: [Float]; let lens, sensorWidth: Float }
    let arrays: [String: Array]
    let rawLength: Int
    let parts: [Part]?
    let frames, nodeCount: Int?
    let fps: Double?
    let floor: Floor?
    let camera: Camera?
  }

  let header: Header
  private let raw: Data

  init?(_ data: Data) {
    let start = data.startIndex
    guard data.count > 8, data.prefix(4).elementsEqual("HYL1".utf8) else { return nil }
    let length = Int(data[(start + 4)..<(start + 8)].withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) })
    guard data.count > 8 + length,
          let header = try? JSONDecoder().decode(Header.self, from: data[(start + 8)..<(start + 8 + length)]),
          let raw = try? (Data(data[(start + 8 + length)...]) as NSData).decompressed(using: .zlib),
          raw.length == header.rawLength else { return nil }
    (self.header, self.raw) = (header, raw as Data)
  }

  /// One array, as it is stored. Nil when it is missing, another type, or runs past the end.
  func array<T>(_ name: String, _ type: T.Type) -> [T]? {
    guard let entry = header.arrays[name] else { return nil }
    let sizes = ["f32": 4, "u32": 4, "i16": 2, "u16": 2, "i8": 1, "u8": 1]
    let count = entry.count * entry.components
    guard sizes[entry.type] == MemoryLayout<T>.size, count > 0, entry.offset >= 0,
          entry.offset + count * MemoryLayout<T>.size <= raw.count else { return nil }
    return raw.withUnsafeBytes { bytes in
      [T](unsafeUninitializedCapacity: count) { out, filled in
        UnsafeMutableRawBufferPointer(out).copyMemory(from: UnsafeRawBufferPointer(rebasing: bytes[entry.offset..<entry.offset + count * MemoryLayout<T>.size]))
        filled = count
      }
    }
  }
}

/// Where a node is: turned, then moved.
struct LiftPlace {
  var turn: simd_quatf
  var move: SIMD3<Float>

  func callAsFunction(_ p: SIMD3<Float>) -> SIMD3<Float> { turn.act(p) + move }
  static func * (a: LiftPlace, b: LiftPlace) -> LiftPlace { LiftPlace(turn: a.turn * b.turn, move: a.turn.act(b.move) + a.move) }
}

/// What a lift is made of, on the GPU, and where all of it is at any moment.
final class LiftScene {
  enum Material: Int {
    case skin, head, shirt, shirtHem, shorts, shortsHem, shoe, sole, steel, hub, core, glass
    var isSolid: Bool { self != .core && self != .glass }
  }
  struct Part {
    let name: String
    let material: Material
    let firstIndex, indexCount: Int
    let disc: LiftFile.Header.Disc?
    /// The lamp behind the lifter picks out the bar's handle too, and no other steel.
    var isEdged: Bool { material != .steel || name.contains("Handle") }
  }

  let device: MTLDevice
  let vertices, triangles, fixes, opens: Int
  let frames: Int
  let fps: Double
  let parts: [Part]
  let camera: LiftFile.Header.Camera
  let floor: LiftFile.Header.Floor?
  let floorShades: Int

  let rest, joints, weights, blend, fixBasis, openMean, openBasis, index, fanStart, fan: MTLBuffer
  let floorTexture: MTLTexture?
  /// A ball that holds everything, all through the rep.
  let reach: (middle: SIMD3<Float>, radius: Float)

  private let binds: [LiftPlace]
  private let nodes: Int
  private let turns: [simd_quatf]
  private let moves: [SIMD3<Float>]
  private let fixWeight, openWeight, floorWeight, heats: [Float]

  /// The last frame leads back into the first, so a rep is as long as its frames.
  var seconds: Double { Double(frames) / fps }

  init?(device: MTLDevice, lifter: Data, movement: Data) {
    guard let body = LiftFile(lifter), let lift = LiftFile(movement),
          let bodyParts = body.header.parts, let gearParts = lift.header.parts,
          let frames = lift.header.frames, let nodes = lift.header.nodeCount, let camera = lift.header.camera, frames > 1,
          let bodyRest = body.array("position", Float.self), let gearRest = lift.array("position", Float.self),
          let bodyJoints = body.array("joints", UInt8.self), let gearJoints = lift.array("joints", UInt8.self),
          let bodyWeights = body.array("weights", UInt8.self), let gearWeights = lift.array("weights", UInt8.self),
          let bodyIndex = body.array("index", UInt32.self), let gearIndex = lift.array("index", UInt32.self),
          let bind = body.array("bind", Float.self),
          let rotation = lift.array("rotation", Int16.self), let translation = lift.array("translation", Float.self),
          let fixScale = lift.array("fixScale", Float.self), let fixBasis = lift.array("fixBasis", Int8.self), let fixWeight = lift.array("fixWeight", Float.self),
          let openMean = lift.array("openMean", UInt8.self), let openScale = lift.array("openScale", Float.self),
          let openBasis = lift.array("openBasis", Int8.self), let openWeight = lift.array("openWeight", Float.self),
          let heat = lift.array("heat", Float.self) else { return nil }

    let own = bodyRest.count / 3, vertices = own + gearRest.count / 3
    let fixes = fixScale.count, opens = openScale.count
    guard rotation.count == frames * nodes * 4, translation.count == frames * nodes * 3, heat.count == frames,
          bodyJoints.count == own * 4, bodyWeights.count == own * 4, gearJoints.count == gearWeights.count, gearJoints.count == (vertices - own) * 4,
          fixBasis.count == fixes * vertices * 3, fixWeight.count == frames * fixes,
          openMean.count == vertices, openBasis.count == opens * vertices, openWeight.count == frames * opens,
          bind.count % 12 == 0, bind.count / 12 <= nodes else { return nil }

    // The lift's own vertices and indices come after the lifter's.
    let index = bodyIndex + gearIndex.map { $0 + UInt32(own) }
    guard index.count % 3 == 0, index.allSatisfy({ $0 < UInt32(vertices) }),
          (bodyJoints + gearJoints).allSatisfy({ Int($0) < nodes }) else { return nil }
    var parts: [Part] = [], blend = [UInt8](repeating: 0, count: vertices)
    for (part, isBody) in bodyParts.map({ ($0, true) }) + gearParts.map({ ($0, false) }) {
      guard let material = Material(part) else { return nil }
      let first = part.firstVertex + (isBody ? 0 : own)
      guard first >= 0, first + part.vertexCount <= vertices else { return nil }
      if part.blend == "dq" { for v in first..<first + part.vertexCount { blend[v] = 1 } }
      parts.append(Part(name: part.name, material: material, firstIndex: part.firstIndex + (isBody ? 0 : bodyIndex.count), indexCount: part.indexCount, disc: part.disc))
    }
    guard parts.allSatisfy({ $0.firstIndex >= 0 && $0.firstIndex + $0.indexCount <= index.count }) else { return nil }

    // The triangles around each vertex, for its normal once everything has moved.
    var fanStart = [UInt32](repeating: 0, count: vertices + 1)
    for v in index { fanStart[Int(v) + 1] += 1 }
    for v in 0..<vertices { fanStart[v + 1] += fanStart[v] }
    var next = fanStart, fan = [UInt32](repeating: 0, count: index.count)
    for (corner, v) in index.enumerated() {
      fan[Int(next[Int(v)])] = UInt32(corner / 3)
      next[Int(v)] += 1
    }

    func buffer<T>(_ values: [T]) -> MTLBuffer? {
      values.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared) }
    }
    guard let restBuffer = buffer(bodyRest + gearRest), let jointBuffer = buffer(bodyJoints + gearJoints), let weightBuffer = buffer(bodyWeights + gearWeights),
          let blendBuffer = buffer(blend), let fixBuffer = buffer(fixBasis), let meanBuffer = buffer(openMean), let openBuffer = buffer(openBasis),
          let indexBuffer = buffer(index), let startBuffer = buffer(fanStart), let fanBuffer = buffer(fan) else { return nil }

    self.device = device
    (self.vertices, self.triangles, self.fixes, self.opens) = (vertices, index.count / 3, fixes, opens)
    (self.frames, self.fps, self.parts, self.camera, self.nodes) = (frames, lift.header.fps ?? 30, parts, camera, nodes)
    (rest, joints, weights, self.blend, self.fixBasis) = (restBuffer, jointBuffer, weightBuffer, blendBuffer, fixBuffer)
    (self.openMean, self.openBasis, self.index, self.fanStart, self.fan) = (meanBuffer, openBuffer, indexBuffer, startBuffer, fanBuffer)
    binds = stride(from: 0, to: bind.count, by: 12).map { at in
      let row = { (r: Int) in SIMD3(bind[at + r * 4], bind[at + r * 4 + 1], bind[at + r * 4 + 2]) }
      let turn = float3x3(rows: [row(0), row(1), row(2)])
      return LiftPlace(turn: simd_quatf(turn).normalized, move: SIMD3(bind[at + 3], bind[at + 7], bind[at + 11]))
    }
    turns = (0..<frames * nodes).map { at in
      simd_quatf(vector: SIMD4((0..<4).map { Float(rotation[at * 4 + $0]) / 32767 })).normalized
    }
    moves = (0..<frames * nodes).map { SIMD3(translation[$0 * 3], translation[$0 * 3 + 1], translation[$0 * 3 + 2]) }
    let low = moves.reduce(moves[0]) { simd_min($0, $1) }, high = moves.reduce(moves[0]) { simd_max($0, $1) }
    reach = ((low + high) / 2, simd_distance(low, high) / 2 + 0.2)
    // Stored to 127; the scale goes with the weight, once.
    self.fixWeight = fixWeight.enumerated().map { $1 * fixScale[$0 % fixes] }
    self.openWeight = openWeight.enumerated().map { $1 * openScale[$0 % opens] }
    heats = heat

    if let floor = lift.header.floor, let mean = lift.array("floorMean", UInt8.self), let scale = lift.array("floorScale", Float.self),
       let basis = lift.array("floorBasis", Int8.self), let weight = lift.array("floorWeight", Float.self),
       mean.count == floor.width * floor.height, basis.count == scale.count * mean.count, weight.count == frames * scale.count {
      self.floor = floor
      floorShades = scale.count
      floorWeight = weight.enumerated().map { $1 * scale[$0 % scale.count] }
      floorTexture = Self.floorTexture(device, floor, mean, basis, scale.count)
    } else {
      (floor, floorShades, floorWeight, floorTexture) = (nil, 0, [], nil)
    }
  }

  /// The floor's shade: what is always there in the first slice, then what comes and goes.
  private static func floorTexture(_ device: MTLDevice, _ floor: LiftFile.Header.Floor, _ mean: [UInt8], _ basis: [Int8], _ shades: Int) -> MTLTexture? {
    let descriptor = MTLTextureDescriptor()
    descriptor.textureType = .type2DArray
    descriptor.pixelFormat = .r16Float
    (descriptor.width, descriptor.height, descriptor.arrayLength) = (floor.width, floor.height, shades + 1)
    guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
    for slice in 0...shades {
      let values: [Float16] = slice == 0 ? mean.map { Float16($0) / 255 } : basis[(slice - 1) * mean.count..<slice * mean.count].map { Float16($0) / 127 }
      values.withUnsafeBytes {
        texture.replace(region: MTLRegionMake2D(0, 0, floor.width, floor.height), mipmapLevel: 0, slice: slice,
                        withBytes: $0.baseAddress!, bytesPerRow: floor.width * 2, bytesPerImage: $0.count)
      }
    }
    return texture
  }

  /// Everything about one moment of the rep.
  struct Moment {
    /// Each node's turn and move from the rest pose, as the shader takes them.
    var skin: [SIMD4<Float>]
    var places: [LiftPlace]
    var fix, open, floor: [Float]
    var heat: Float
  }

  /// Between two frames as well as on them, so it is as smooth at a quarter speed as at full.
  func moment(_ time: Double) -> Moment {
    let place = min(max(0, time * fps), Double(frames))
    let whole = min(Int(place), frames - 1), after = (whole + 1) % frames
    let part = Float(place - Double(whole))
    func mix(_ values: [Float], _ each: Int) -> [Float] {
      (0..<each).map { values[whole * each + $0] * (1 - part) + values[after * each + $0] * part }
    }
    var skin: [SIMD4<Float>] = [], places: [LiftPlace] = []
    skin.reserveCapacity(nodes * 2)
    for node in 0..<nodes {
      let a = whole * nodes + node, b = after * nodes + node
      let here = LiftPlace(turn: simd_slerp(turns[a], turns[b], part), move: moves[a] * (1 - part) + moves[b] * part)
      places.append(here)
      let full = node < binds.count ? here * binds[node] : here
      skin.append(full.turn.vector)
      skin.append(SIMD4(full.move, 0))
    }
    return Moment(skin: skin, places: places, fix: mix(fixWeight, fixes), open: mix(openWeight, opens), floor: mix(floorWeight, floorShades), heat: mix(heats, 1)[0])
  }
}

private extension LiftScene.Material {
  init?(_ part: LiftFile.Header.Part) {
    let known: [String: Self] = ["skin": .skin, "head": .head, "shirt": .shirt, "shorts": .shorts, "shoe": .shoe, "sole": .sole,
                                 "steel": .steel, "hub": .hub, "core": .core, "glass": .glass]
    guard let found = known[part.material] else { return nil }
    let hem = part.name.hasSuffix("Hem")
    self = hem && found == .shirt ? .shirtHem : hem && found == .shorts ? .shortsHem : found
  }
}
