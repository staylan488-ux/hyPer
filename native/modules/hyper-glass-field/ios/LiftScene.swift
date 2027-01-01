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
      let box: Box?
    }
    struct Floor: Decodable { let width, height: Int; let minX, minY, maxX, maxY: Float }
    struct Camera: Decodable { let eye, target: [Float]; let lens, sensorWidth: Float }
    struct Box: Decodable { let node: Int; let center, half: [Float] }
    let arrays: [String: Array]
    let rawLength: Int
    let parts: [Part]?
    let frames, nodeCount: Int?
    let fps: Double?
    let floor: Floor?
    let camera: Camera?
    /// Where the lamps stand round, how warm the weight gets, and what the lamp behind the lifter reaches.
    let studio: [Float]?
    let glow: Float?
    let edge: [String]?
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

  /// One array, as it is stored. Nil when it is missing, another type, or runs past the end;
  /// empty is fine, since a push-up has nothing but the lifter.
  func array<T>(_ name: String, _ type: T.Type) -> [T]? {
    guard let entry = header.arrays[name] else { return nil }
    let sizes = ["f32": 4, "u32": 4, "i16": 2, "u16": 2, "i8": 1, "u8": 1]
    let count = entry.count * entry.components
    guard sizes[entry.type] == MemoryLayout<T>.size, count >= 0, entry.offset >= 0,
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
    case skin, head, shirt, shirtHem, shorts, shortsHem, shoe, sole, steel, hub, stub, pad, frame, cable, plate, core, glass
    var isSolid: Bool { self != .core && self != .glass }
  }
  struct Part {
    let name: String
    let material: Material
    let firstIndex, indexCount: Int
    let disc: LiftFile.Header.Disc?
    let box: LiftFile.Header.Box?
    /// Whether the lamp behind the lifter reaches it.
    let isEdged: Bool
    /// A stack's plates from the lowest up: where each one's triangles are, and the heights it has to itself.
    var plates: [(firstIndex: Int, indexCount: Int, from: Float, to: Float)] = []
  }

  let device: MTLDevice
  let vertices, triangles, fixes, opens: Int
  let frames: Int
  let fps: Double
  let parts: [Part]
  let camera: LiftFile.Header.Camera
  /// The middle the lamps stand round, and the weight's warmth at its height.
  let studio: SIMD3<Float>
  let glow: Float
  let floor: LiftFile.Header.Floor?
  let floorShades: Int

  let rest, joints, weights, blend, fixBasis, openMean, openBasis, index, fanStart, fan, under: MTLBuffer
  let floorTexture: MTLTexture?
  /// A ball that holds everything, all through the rep.
  let reach: (middle: SIMD3<Float>, radius: Float)
  /// The points that stick out farthest, whichever way it is looked at and wherever the rep is.
  let outline: [SIMD3<Float>]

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
          let studio = lift.header.studio, studio.count == 3, let glow = lift.header.glow, let edge = lift.header.edge,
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
    var index = bodyIndex + gearIndex.map { $0 + UInt32(own) }
    guard index.count % 3 == 0, index.allSatisfy({ $0 < UInt32(vertices) }),
          (bodyJoints + gearJoints).allSatisfy({ Int($0) < nodes }) else { return nil }
    var parts: [Part] = [], blend = [UInt8](repeating: 0, count: vertices)
    for (part, isBody) in bodyParts.map({ ($0, true) }) + gearParts.map({ ($0, false) }) {
      guard let material = Material(part) else { return nil }
      let first = part.firstVertex + (isBody ? 0 : own)
      guard first >= 0, first + part.vertexCount <= vertices else { return nil }
      if part.blend == "dq" { for v in first..<first + part.vertexCount { blend[v] = 1 } }
      parts.append(Part(name: part.name, material: material, firstIndex: part.firstIndex + (isBody ? 0 : bodyIndex.count), indexCount: part.indexCount, disc: part.disc, box: part.box, isEdged: edge.contains(part.name)))
    }
    guard parts.allSatisfy({ $0.firstIndex >= 0 && $0.firstIndex + $0.indexCount <= index.count }) else { return nil }
    for at in parts.indices where parts[at].material == .glass && parts[at].box != nil {
      parts[at].plates = Self.plates(of: parts[at], &index) { gearRest[(Int($0) - own) * 3 + 2] }
    }

    // What a point lies on: itself, but for a hem.
    var under = Array(0..<UInt32(vertices))
    for (cloth, band) in [(Material.shirt, Material.shirtHem), (.shorts, .shortsHem)] {
      guard let part = parts.first(where: { $0.material == cloth }), let hem = parts.first(where: { $0.material == band }) else { continue }
      Self.trim(part, under: hem, &index, &under, bodyRest)
    }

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
      values.isEmpty ? nil : values.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared) }
    }
    guard let restBuffer = buffer(bodyRest + gearRest), let jointBuffer = buffer(bodyJoints + gearJoints), let weightBuffer = buffer(bodyWeights + gearWeights),
          let blendBuffer = buffer(blend), let fixBuffer = buffer(fixBasis), let meanBuffer = buffer(openMean), let openBuffer = buffer(openBasis),
          let indexBuffer = buffer(index), let startBuffer = buffer(fanStart), let fanBuffer = buffer(fan), let underBuffer = buffer(under) else { return nil }

    self.device = device
    (self.vertices, self.triangles, self.fixes, self.opens) = (vertices, index.count / 3, fixes, opens)
    (self.frames, self.fps, self.parts, self.camera, self.nodes) = (frames, lift.header.fps ?? 30, parts, camera, nodes)
    (self.studio, self.glow) = (SIMD3(studio[0], studio[1], studio[2]), glow)
    (rest, joints, weights, self.blend, self.fixBasis) = (restBuffer, jointBuffer, weightBuffer, blendBuffer, fixBuffer)
    (self.openMean, self.openBasis, self.index, self.fanStart, self.fan, self.under) = (meanBuffer, openBuffer, indexBuffer, startBuffer, fanBuffer, underBuffer)
    binds = stride(from: 0, to: bind.count, by: 12).map { at in
      let row = { (r: Int) in SIMD3(bind[at + r * 4], bind[at + r * 4 + 1], bind[at + r * 4 + 2]) }
      let turn = float3x3(rows: [row(0), row(1), row(2)])
      return LiftPlace(turn: simd_quatf(turn).normalized, move: SIMD3(bind[at + 3], bind[at + 7], bind[at + 11]))
    }
    turns = (0..<frames * nodes).map { at in
      simd_quatf(vector: SIMD4((0..<4).map { Float(rotation[at * 4 + $0]) / 32767 })).normalized
    }
    moves = (0..<frames * nodes).map { SIMD3(translation[$0 * 3], translation[$0 * 3 + 1], translation[$0 * 3 + 2]) }
    outline = Self.outline(rest: bodyRest + gearRest, joints: bodyJoints + gearJoints, weights: bodyWeights + gearWeights,
                           binds: binds, turns: turns, moves: moves, frames: frames)
    let low = outline.reduce(outline[0]) { simd_min($0, $1) }, high = outline.reduce(outline[0]) { simd_max($0, $1) }
    let middle = (low + high) / 2
    reach = (middle, outline.reduce(0) { max($0, simd_distance($1, middle)) } + 0.03)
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

  /// Behind its hems the cloth is folded in, and was cut off along its triangles: a row of teeth under a smooth
  /// band. So it ends a little sooner, and there it is sewn to the band, or a deep bend would slide it out again.
  private static func trim(_ part: Part, under hem: Part, _ index: inout [UInt32], _ under: inout [UInt32], _ rest: [Float]) {
    func at(_ v: UInt32) -> SIMD3<Float> { SIMD3(rest[Int(v) * 3], rest[Int(v) * 3 + 1], rest[Int(v) * 3 + 2]) }
    func left() -> [Int] { stride(from: part.firstIndex, to: part.firstIndex + part.indexCount, by: 3).filter { index[$0] != index[$0 + 1] } }
    func sides(_ triangles: [Int]) -> [SIMD2<UInt32>: Int] {
      var sides: [SIMD2<UInt32>: Int] = [:]
      for t in triangles { for k in 0..<3 { let a = index[t + k], b = index[t + (k + 1) % 3]; sides[SIMD2(min(a, b), max(a, b)), default: 0] += 1 } }
      return sides
    }
    func end(_ sides: [SIMD2<UInt32>: Int]) -> Set<UInt32> { Set(sides.filter { $0.value == 1 }.flatMap { [$0.key.x, $0.key.y] }) }
    // The fold, then the row it hangs from. Where the cloth just ends, under other cloth, its rows are wider.
    for width: Float in [0.003, 0.006] {
      let triangles = left(), sides = sides(triangles), end = end(sides)
      let narrow = Set(sides.keys.filter { end.contains($0.x) != end.contains($0.y) && simd_distance(at($0.x), at($0.y)) < width }.map { end.contains($0.x) ? $0.x : $0.y })
      for t in triangles where narrow.contains(index[t]) || narrow.contains(index[t + 1]) || narrow.contains(index[t + 2]) {
        (index[t + 1], index[t + 2]) = (index[t], index[t])
      }
    }
    let band = Set(index[hem.firstIndex..<hem.firstIndex + hem.indexCount]).map { ($0, at($0)) }
    let triangles = left(), sides = sides(triangles), end = end(sides)
    // The cloth beside the hem is its last row or two, so each point looks for its own among those.
    let beside = Set(sides.keys.filter { end.contains($0.x) || end.contains($0.y) }.flatMap { [$0.x, $0.y] }).subtracting(end).map { ($0, at($0)) }
    for (v, here) in band {
      if let near = beside.min(by: { simd_distance_squared($0.1, here) < simd_distance_squared($1.1, here) }) { under[Int(v)] = near.0 }
    }
    var sewn: [UInt32: UInt32] = [:]
    for v in end {
      let here = at(v), near = band.min { simd_distance_squared($0.1, here) < simd_distance_squared($1.1, here) }
      if let near, simd_distance(near.1, here) < 0.012 { sewn[v] = near.0 }
    }
    for t in triangles { for k in t..<t + 3 { index[k] = sewn[index[k]] ?? index[k] } }
  }

  /// Glass has to be drawn from the far plate to the near one, so a stack's triangles are put in order of their plates.
  private static func plates(of part: Part, _ index: inout [UInt32], height: (UInt32) -> Float) -> [(firstIndex: Int, indexCount: Int, from: Float, to: Float)] {
    let triangles = stride(from: part.firstIndex, to: part.firstIndex + part.indexCount, by: 3).map { at -> (corners: [UInt32], low: Float, high: Float) in
      let corners = Array(index[at..<at + 3]), heights = corners.map(height)
      return (corners, heights.min()!, heights.max()!)
    }.sorted { $0.low < $1.low }
    var plates: [(firstIndex: Int, indexCount: Int, from: Float, to: Float)] = []
    for (n, triangle) in triangles.enumerated() {
      let first = part.firstIndex + n * 3
      index.replaceSubrange(first..<first + 3, with: triangle.corners)
      if let last = plates.last, triangle.low <= last.to + 1e-5 {
        plates[plates.count - 1] = (last.firstIndex, last.indexCount + 3, last.from, max(last.to, triangle.high))
      } else {
        plates.append((first, 3, triangle.low, triangle.high))
      }
    }
    for n in plates.indices.dropFirst() {
      let between = (plates[n - 1].to + plates[n].from) / 2
      (plates[n - 1].to, plates[n].from) = (between, between)
    }
    if !plates.isEmpty { (plates[0].from, plates[plates.count - 1].to) = (-.infinity, .infinity) }
    return plates
  }

  /// Looked for in a part of the points and of the frames: it only has to be right to a centimetre or two.
  private static func outline(rest: [Float], joints: [UInt8], weights: [UInt8], binds: [LiftPlace], turns: [simd_quatf], moves: [SIMD3<Float>], frames: Int) -> [SIMD3<Float>] {
    let ways = (0..<160).map { n -> SIMD3<Float> in
      let z = 1 - 2 * (Float(n) + 0.5) / 160, around = Float(n) * 2.399963, r = (1 - z * z).squareRoot()
      return SIMD3(r * cos(around), r * sin(around), z)
    }
    let nodes = moves.count / frames
    var far = [Float](repeating: -.infinity, count: ways.count), found = [SIMD3<Float>](repeating: .zero, count: ways.count)
    for frame in stride(from: 0, to: frames, by: max(1, frames / 10)) {
      let places = (0..<nodes).map { node -> LiftPlace in
        let here = LiftPlace(turn: turns[frame * nodes + node], move: moves[frame * nodes + node])
        return node < binds.count ? here * binds[node] : here
      }
      for v in stride(from: 0, to: rest.count / 3, by: 17) {
        let p = SIMD3(rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2])
        let at = (0..<4).reduce(SIMD3<Float>.zero) { sum, k in
          let weight = weights[v * 4 + k]
          return weight == 0 ? sum : sum + places[Int(joints[v * 4 + k])](p) * (Float(weight) / 255)
        }
        for (n, way) in ways.enumerated() {
          let out = simd_dot(at, way)
          if out > far[n] { (far[n], found[n]) = (out, at) }
        }
      }
    }
    return found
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
                                 "steel": .steel, "hub": .hub, "stub": .stub, "pad": .pad, "frame": .frame, "cable": .cable, "plate": .plate, "core": .core, "glass": .glass]
    guard let found = known[part.material] else { return nil }
    let hem = part.name.hasSuffix("Hem")
    self = hem && found == .shirt ? .shirtHem : hem && found == .shorts ? .shortsHem : found
  }
}
