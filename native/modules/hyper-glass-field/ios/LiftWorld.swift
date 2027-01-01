import Foundation
import Metal
import simd

/// How the studio is lit and what the figure is made of: the Blender scenes' own numbers, in linear
/// light. The lamps stand round the figure and turn with the camera.
struct LiftLook {
  struct Lamp {
    /// Its middle from the studio's: to the right of the camera's line, back towards the camera, and up.
    var place: SIMD3<Float>
    /// How far over the studio's middle it is aimed.
    var aim: Float = 0
    var size: SIMD2<Float>
    var watts: Float
    var tone = SIMD3<Float>(1, 1, 1)
    /// It draws the lifter's edge, and leaves the weights alone.
    var edge = false
  }
  struct Stuff {
    var tone: Float, rough: Float
    /// What it gives back face on.
    var shine: Float = 0.028
    static let nap: Float = 0.12
  }
  struct Glass {
    var low = SIMD3<Float>(0.33, 0.31, 0.32), high = SIMD3<Float>(0.40, 0.43, 0.465)
    var clear = SIMD3<Float>(0.93, 0.94, 0.96)
    var gain: Float = 0.8, solid: Float = 0.6, rough: Float = 0.34, shine: Float = 0.024
    var deep = SIMD3<Float>(0.6, 0.15, 0.022), warm = SIMD3<Float>(0.88, 0.285, 0.062)
    /// How strongly the warm body inside glows, and how far it tints the smoke.
    var glow: Float, tint: Float
    var rim = SIMD3<Float>(0.80, 0.83, 0.88)
    var rimGain: Float
    /// How much of the lamps and of the room reaches the inside of its far side.
    var inside: Float = 0.35, insideRoom: Float = 0.5
  }

  var lamps: [Lamp]
  var room: Float
  var bounce: Float
  /// By `LiftScene.Material`.
  var stuff: [Stuff]
  var glass: Glass
  /// Whether the floor takes a shadow.
  var grounded: Bool

  static let sky = SIMD3<Float>(0.96, 0.98, 1)
  /// Graphite leans a little to blue.
  static let lean = SIMD3<Float>(1, 1.01, 1.035)

  private static func studio(key: Float, fill: Float, edge: Float, edgeSize: SIMD2<Float>, top: Float) -> [Lamp] {
    [
      Lamp(place: SIMD3(-2.1, 1.9, 2.1), size: SIMD2(1.7, 1.7), watts: key),
      Lamp(place: SIMD3(2.4, 2.6, 0.5), size: SIMD2(2.2, 2.2), watts: fill),
      Lamp(place: SIMD3(1.45, -2.5, -0.3), aim: 0.05, size: edgeSize, watts: edge, tone: SIMD3(1, 0.985, 0.96), edge: true),
      Lamp(place: SIMD3(0, -0.4, 2.6), size: SIMD2(1.8, 1.8), watts: top),
    ]
  }
  private static func graphite(skin: Float, shirt: Float, shirtHem: Float, shorts: Float, shortsHem: Float, shoe: Float, sole: Float, steel: Float, pad: Float, frame: Float) -> [Stuff] {
    [
      Stuff(tone: skin, rough: 0.62), Stuff(tone: skin, rough: 0.62),
      Stuff(tone: shirt, rough: 0.8), Stuff(tone: shirtHem, rough: 0.62),
      Stuff(tone: shorts, rough: 0.8), Stuff(tone: shortsHem, rough: 0.62),
      Stuff(tone: shoe, rough: 0.62), Stuff(tone: sole, rough: 0.62),
      Stuff(tone: steel, rough: 0.5), Stuff(tone: steel, rough: 0.5), Stuff(tone: 0.018, rough: 0.95, shine: 0.004),
      Stuff(tone: pad, rough: 0.55, shine: 0.032), Stuff(tone: frame, rough: 0.42, shine: 0.04),
      Stuff(tone: steel, rough: 0.5), Stuff(tone: frame, rough: 0.42, shine: 0.04),
    ]
  }

  static let light = LiftLook(
    lamps: studio(key: 90, fill: 14, edge: 115, edgeSize: SIMD2(0.75, 1.6), top: 26), room: 0.42, bounce: 0.1,
    stuff: graphite(skin: 0.115, shirt: 0.052, shirtHem: 0.07, shorts: 0.036, shortsHem: 0.05, shoe: 0.05, sole: 0.125, steel: 0.05, pad: 0.03, frame: 0.026),
    glass: Glass(glow: 0.6, tint: 1, rimGain: 0.32), grounded: true)

  static let dark = LiftLook(
    lamps: studio(key: 56, fill: 9, edge: 290, edgeSize: SIMD2(0.42, 1.4), top: 20), room: 0.21, bounce: 0.08,
    stuff: graphite(skin: 0.165, shirt: 0.088, shirtHem: 0.118, shorts: 0.064, shortsHem: 0.09, shoe: 0.095, sole: 0.185, steel: 0.095, pad: 0.072, frame: 0.07),
    glass: Glass(glow: 0.38, tint: 0.8, rimGain: 0.34), grounded: false)
}

/// Where someone is looking from.
struct LiftGaze: Equatable {
  /// Turned from the opening angle, and tipped from it, in radians.
  var turn: Float = 0, tip: Float = 0
  var zoom: Float = 1
  /// How far the picture has been moved, in half heights.
  var shift = SIMD2<Float>(0, 0)
}

/// Draws a lift. No UIKit, so it can be run and looked at on a Mac (native/scripts/lift-shots).
final class LiftWorld {
  static let color = MTLPixelFormat.bgra8Unorm
  /// What the figure is drawn in, before it goes onto the page.
  private static let raw = MTLPixelFormat.rgba16Float
  private static let depth = MTLPixelFormat.depth32Float
  private static let samples = 4
  private static let lamps = 4, cast = 640

  /// The programs, compiled once.
  final class Tools {
    let device: MTLDevice
    let queue: MTLCommandQueue
    fileprivate let pose, face, reach, spread: MTLComputePipelineState
    fileprivate let cast, graphite, glass, core, floor, page: MTLRenderPipelineState
    fileprivate let solid, over: MTLDepthStencilState

    init?(device: MTLDevice? = MTLCreateSystemDefaultDevice()) {
      guard let device, let queue = device.makeCommandQueue() else { return nil }
      (self.device, self.queue) = (device, queue)
      do {
        let library = try device.makeLibrary(source: liftSource, options: nil)
        func function(_ name: String) throws -> MTLFunction {
          guard let made = library.makeFunction(name: name) else { throw NSError(domain: "hyPer.lift", code: 1, userInfo: [NSLocalizedDescriptionKey: name]) }
          return made
        }
        pose = try device.makeComputePipelineState(function: function("liftPose"))
        face = try device.makeComputePipelineState(function: function("liftFace"))
        reach = try device.makeComputePipelineState(function: function("liftReach"))
        spread = try device.makeComputePipelineState(function: function("liftSpread"))
        enum Over { case nothing, figure, page }
        func pipeline(_ vertex: String, _ fragment: String, _ over: Over) throws -> MTLRenderPipelineState {
          let descriptor = MTLRenderPipelineDescriptor()
          descriptor.vertexFunction = try function(vertex)
          descriptor.fragmentFunction = try function(fragment)
          let color = descriptor.colorAttachments[0]!
          color.pixelFormat = over == .page ? LiftWorld.color : LiftWorld.raw
          if over != .page {
            descriptor.rasterSampleCount = LiftWorld.samples
            descriptor.depthAttachmentPixelFormat = LiftWorld.depth
          }
          if over != .nothing {
            color.isBlendingEnabled = true
            // Glass lets each colour through by its own amount.
            color.destinationRGBBlendFactor = over == .figure ? .source1Color : .oneMinusSourceAlpha
            color.destinationAlphaBlendFactor = over == .figure ? .source1Alpha : .oneMinusSourceAlpha
          }
          return try device.makeRenderPipelineState(descriptor: descriptor)
        }
        graphite = try pipeline("liftVertex", "liftGraphite", .nothing)
        glass = try pipeline("liftVertex", "liftGlass", .figure)
        core = try pipeline("liftVertex", "liftCore", .figure)
        floor = try pipeline("liftFloorVertex", "liftFloor", .page)
        page = try pipeline("liftPageVertex", "liftPage", .page)
        let shadow = MTLRenderPipelineDescriptor()
        shadow.vertexFunction = try function("liftCast")
        shadow.depthAttachmentPixelFormat = LiftWorld.depth
        cast = try device.makeRenderPipelineState(descriptor: shadow)
      } catch {
        NSLog("hyPer Lift could not prepare its programs: %@", error.localizedDescription)
        return nil
      }
      let test = MTLDepthStencilDescriptor()
      test.depthCompareFunction = .less
      test.isDepthWriteEnabled = true
      let read = MTLDepthStencilDescriptor()
      read.depthCompareFunction = .less
      guard let solid = device.makeDepthStencilState(descriptor: test), let over = device.makeDepthStencilState(descriptor: read) else { return nil }
      (self.solid, self.over) = (solid, over)
    }
  }

  let tools: Tools
  let scene: LiftScene
  var looks: (light: LiftLook, dark: LiftLook) = (.light, .dark)
  /// The opening view.
  var camera: LiftFile.Header.Camera
  private let at, face, raw, reach: MTLBuffer
  private let shadows: MTLTexture
  private var posed: Double?
  private var moment: LiftScene.Moment
  private var targets: (color: MTLTexture, depth: MTLTexture, figure: MTLTexture)?

  init?(tools: Tools, scene: LiftScene) {
    guard let at = tools.device.makeBuffer(length: scene.vertices * 16, options: .storageModeShared),
          let face = tools.device.makeBuffer(length: scene.vertices * 16, options: .storageModePrivate),
          let raw = tools.device.makeBuffer(length: scene.vertices * 16, options: .storageModePrivate),
          let reach = tools.device.makeBuffer(length: scene.vertices * 16, options: .storageModePrivate) else { return nil }
    let picture = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Self.depth, width: Self.cast, height: Self.cast, mipmapped: false)
    (picture.textureType, picture.arrayLength) = (.type2DArray, Self.lamps)
    (picture.usage, picture.storageMode) = ([.renderTarget, .shaderRead], .private)
    guard let shadows = tools.device.makeTexture(descriptor: picture) else { return nil }
    (self.tools, self.scene, self.at, self.face, self.raw, self.reach, self.shadows) = (tools, scene, at, face, raw, reach, shadows)
    camera = scene.camera
    moment = scene.moment(0)
  }

  /// The points as they were last posed, for checking against the originals.
  var points: [SIMD3<Float>] {
    let values = at.contents().bindMemory(to: SIMD4<Float>.self, capacity: scene.vertices)
    return (0..<scene.vertices).map { SIMD3(values[$0].x, values[$0].y, values[$0].z) }
  }

  // MARK: The camera

  /// How far it can be tipped from the opening angle: from just over the floor to nearly overhead.
  var tips: ClosedRange<Float> {
    let from = SIMD3(camera.eye[0], camera.eye[1], camera.eye[2]) - SIMD3(camera.target[0], camera.target[1], camera.target[2])
    let opening = asin(from.z / simd_length(from))
    return (min(0, -0.06 - opening))...max(0, 1.45 - opening)
  }

  private static func looking(from eye: SIMD3<Float>, at target: SIMD3<Float>) -> float4x4 {
    let z = simd_normalize(eye - target), x = simd_normalize(simd_cross(SIMD3(0, 0, 1), z)), y = simd_cross(z, x)
    return float4x4(rows: [SIMD4(x, -simd_dot(x, eye)), SIMD4(y, -simd_dot(y, eye)), SIMD4(z, -simd_dot(z, eye)), SIMD4(0, 0, 0, 1)])
  }
  /// How much of the picture these points fill from the middle out, 1 to the edge.
  private static func filled(_ points: [SIMD3<Float>], _ look: float4x4, _ half: Float, _ aspect: Float) -> Float {
    points.reduce(0) { most, point in
      let p = look * SIMD4(point, 1)
      return max(most, max(abs(p.x) / aspect, abs(p.y)) / max(0.1, -p.z) / half)
    }
  }

  /// The eye, and the turn from the world to the screen, for a view of this shape.
  private func view(_ gaze: LiftGaze, aspect: Float) -> (eye: SIMD3<Float>, view: float4x4, around: Float) {
    let saved = camera
    let target = SIMD3(saved.target[0], saved.target[1], saved.target[2])
    let from = SIMD3(saved.eye[0], saved.eye[1], saved.eye[2]) - target
    let far = simd_length(from)
    let around = atan2(from.y, from.x) + gaze.turn
    let up = asin(from.z / far) + gaze.tip
    let eye = target + far * SIMD3(cos(up) * cos(around), cos(up) * sin(around), sin(up))
    // The saved lens fills a 4:3 picture. A narrower view keeps its width, a wider one its height.
    let wide = saved.sensorWidth / 2 / saved.lens
    let whole = aspect < 4.0 / 3 ? wide / aspect : wide * 0.75
    let look = Self.looking(from: eye, at: target)
    // From the side a bench or a machine is longer than from where it opened: it steps back as far as
    // that takes, and never closer than the opening view.
    let opening = Self.filled(scene.outline, Self.looking(from: target + from, at: target), whole, aspect)
    let half = whole * max(1, Self.filled(scene.outline, look, whole, aspect) / max(0.94, opening)) / gaze.zoom

    let near = max(0.05, far - 3), end = far + 5
    var lens = float4x4(diagonal: SIMD4(1 / (half * aspect), 1 / half, end / (near - end), 0))
    lens[2][0] = gaze.shift.x / aspect
    lens[2][1] = gaze.shift.y
    lens[2][3] = -1
    lens[3][2] = near * end / (near - end)
    return (eye, lens * look, around)
  }

  // MARK: Drawing

  private struct ShaderLamp { var middle, across, up, toward, glow: SIMD4<Float>; var view: float4x4; var sight: SIMD4<Float> }
  private struct ShaderWorld {
    var view: float4x4
    var eye, room, bounce: SIMD4<Float>
    var weight, disc: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
    var stack, stackHalf, stackTurn: SIMD4<Float>
    var floorBox, floorTint: SIMD4<Float>
    var lamps: (ShaderLamp, ShaderLamp, ShaderLamp, ShaderLamp)
  }
  private struct ShaderStuff { var tone, shine: SIMD4<Float> }
  private struct ShaderGlass { var middle, across, up, half, low, high, clear, deep, warm, rim, kind: SIMD4<Float>; var reach = SIMD4<Float>.zero }

  private func shaderLamp(_ lamp: LiftLook.Lamp, around: Float) -> ShaderLamp {
    let back = SIMD3(cos(around), sin(around), 0), right = SIMD3(-back.y, back.x, 0)
    let middle = scene.studio + lamp.place.x * right + lamp.place.y * back + SIMD3(0, 0, lamp.place.z)
    let toward = simd_normalize(scene.studio + SIMD3(0, 0, lamp.aim) - middle)
    let across = simd_normalize(simd_cross(toward, SIMD3(0, 0, 1))), up = simd_cross(across, toward)
    let half = lamp.size / 2
    // It looks along its own light, just wide enough for everything the lift ever reaches.
    let reach = scene.reach, far = simd_distance(middle, reach.middle)
    let off = acos(min(1, simd_dot(toward, (reach.middle - middle) / far)))
    let wide = 1 / tan(min(1.3, asin(min(0.95, reach.radius / far)) + off))
    let view = float4x4(rows: [
      SIMD4(across, -simd_dot(across, middle)) * wide, SIMD4(up, -simd_dot(up, middle)) * wide,
      SIMD4(0, 0, 0, 0), SIMD4(toward, -simd_dot(toward, middle)),
    ])
    return ShaderLamp(middle: SIMD4(middle, lamp.watts * Self.watt), across: SIMD4(across * half.x, 0), up: SIMD4(up * half.y, 0),
                      toward: SIMD4(toward, 0), glow: SIMD4(lamp.tone, lamp.edge ? 1 : 0), view: view,
                      sight: SIMD4(max(0.05, far - reach.radius), 2 * reach.radius, half.x * wide, half.y * wide))
  }
  /// A lamp's watts as light leaving each part of it, times its size.
  private static let watt: Float = 1 / .pi

  private func target(_ size: (Int, Int)) -> (color: MTLTexture, depth: MTLTexture, figure: MTLTexture)? {
    if let targets, targets.color.width == size.0, targets.color.height == size.1 { return targets }
    func make(_ format: MTLPixelFormat, kept: Bool = false) -> MTLTexture? {
      let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: size.0, height: size.1, mipmapped: false)
      descriptor.usage = kept ? [.renderTarget, .shaderRead] : .renderTarget
      if !kept {
        descriptor.textureType = .type2DMultisample
        descriptor.sampleCount = Self.samples
      }
      // Never leaves the tile it is drawn in.
      descriptor.storageMode = !kept && tools.device.supportsFamily(.apple1) ? .memoryless : .private
      return tools.device.makeTexture(descriptor: descriptor)
    }
    guard let color = make(Self.raw), let depth = make(Self.depth), let figure = make(Self.raw, kept: true) else { return nil }
    targets = (color, depth, figure)
    return targets
  }

  /// What is lifted, a disc or a box, where it is now.
  private struct Weight {
    let shell: LiftScene.Part, core: LiftScene.Part?
    let middle: SIMD3<Float>, turn: simd_quatf
    /// Along the disc's axis, or the box's own side.
    let across: SIMD3<Float>
    let radius: Float, half: SIMD3<Float>
  }
  private var weights: [Weight] {
    scene.parts.filter { $0.material == .glass }.compactMap { part in
      guard let node = part.disc?.node ?? part.box?.node, let center = part.disc?.center ?? part.box?.center else { return nil }
      let place = moment.places[node], axis = part.disc?.axis ?? [1, 0, 0], half = part.box?.half ?? [0, 0, 0]
      return Weight(shell: part, core: scene.parts.first { $0.material == .core && $0.name == part.name + "Core" },
                    middle: place(SIMD3(center[0], center[1], center[2])), turn: place.turn,
                    across: simd_normalize(place.turn.act(SIMD3(axis[0], axis[1], axis[2]))),
                    radius: part.disc?.radius ?? 0, half: SIMD3(half[0], half[1], half[2]))
    }
  }
  /// A stack's plates as the one block they are to a lamp.
  private func stack(_ plates: [Weight]) -> (middle: SIMD4<Float>, half: SIMD4<Float>, turn: SIMD4<Float>) {
    guard let first = plates.first else { return (.zero, .zero, .zero) }
    let own = plates.map { (first.turn.inverse.act($0.middle - first.middle), $0.half) }
    let low = own.reduce(own[0].0) { simd_min($0, $1.0 - $1.1) }, high = own.reduce(own[0].0) { simd_max($0, $1.0 + $1.1) }
    return (SIMD4(first.middle + first.turn.act((low + high) / 2), 1), SIMD4((high - low) / 2, 0), first.turn.vector)
  }

  /// One picture, clear where there is nothing. From one thread at a time.
  func draw(_ time: Double, _ gaze: LiftGaze, light: Bool, contrast: Bool = false, into output: MTLTexture, command: MTLCommandBuffer) {
    guard let target = target((output.width, output.height)) else { return }
    if posed != time {
      moment = scene.moment(time)
      pose(command)
      posed = time
    }
    let look = light ? looks.light : looks.dark, heat = moment.heat * scene.glow
    let (eye, view, around) = view(gaze, aspect: Float(output.width) / Float(output.height))
    let weights = weights, discs = weights.filter { $0.radius > 0 }, stack = stack(weights.filter { $0.radius == 0 })
    let middles = (0..<4).map { $0 < discs.count ? SIMD4(discs[$0].middle, 1) : .zero }
    let sides = (0..<4).map { $0 < discs.count ? SIMD4(discs[$0].across, discs[$0].radius) : .zero }
    let lamps = look.lamps.map { shaderLamp($0, around: around) }
    var world = ShaderWorld(
      view: view, eye: SIMD4(eye, 1), room: SIMD4(LiftLook.sky * look.room, 0), bounce: SIMD4(LiftLook.sky * look.bounce, 0),
      weight: (middles[0], middles[1], middles[2], middles[3]), disc: (sides[0], sides[1], sides[2], sides[3]),
      stack: stack.middle, stackHalf: stack.half, stackTurn: stack.turn,
      floorBox: scene.floor.map { SIMD4($0.minX, $0.minY, $0.maxX, $0.maxY) } ?? .zero,
      floorTint: SIMD4(SIMD3(34, 32, 30) / 255, 1), lamps: (lamps[0], lamps[1], lamps[2], lamps[3]))
    let length = MemoryLayout<ShaderWorld>.stride
    shade(command, &world, lamps)

    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = target.color
    pass.colorAttachments[0].resolveTexture = target.figure
    pass.colorAttachments[0].loadAction = .clear
    pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0)
    pass.colorAttachments[0].storeAction = .multisampleResolve
    pass.depthAttachment.texture = target.depth
    pass.depthAttachment.loadAction = .clear
    pass.depthAttachment.clearDepth = 1
    pass.depthAttachment.storeAction = .dontCare
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
    encoder.setFrontFacing(.counterClockwise)
    encoder.setVertexBytes(&world, length: length, index: 0)
    encoder.setFragmentBytes(&world, length: length, index: 0)
    for (index, buffer) in [at, face, reach].enumerated() { encoder.setVertexBuffer(buffer, offset: 0, index: index + 1) }
    func draw(_ part: LiftScene.Part) {
      encoder.drawIndexedPrimitives(type: .triangle, indexCount: part.indexCount, indexType: .uint32, indexBuffer: scene.index, indexBufferOffset: part.firstIndex * 4)
    }

    encoder.setRenderPipelineState(tools.graphite)
    encoder.setDepthStencilState(tools.solid)
    encoder.setCullMode(.none)
    for part in scene.parts where part.material.isSolid {
      let stuff = look.stuff[part.material.rawValue]
      let tone = LiftLook.lean * stuff.tone * (contrast ? (light ? 0.7 : 1.4) : 1)
      var own = ShaderStuff(tone: SIMD4(tone, stuff.rough), shine: SIMD4(stuff.shine, LiftLook.Stuff.nap, part.isEdged ? 1 : 0, 0))
      encoder.setFragmentBytes(&own, length: MemoryLayout<ShaderStuff>.stride, index: 1)
      // A hem lies a millimetre outside its cloth, which would come through it in a deep bend: it wins by three.
      let isHem = part.material == .shirtHem || part.material == .shortsHem
      encoder.setDepthBias(isHem ? -4500 : 0, slopeScale: 0, clamp: 0)
      draw(part)
    }
    encoder.setDepthBias(0, slopeScale: 0, clamp: 0)

    // The glass over it, the farther weight first: its far side, the warmth in it, then its near side.
    encoder.setDepthStencilState(tools.over)
    for weight in weights.sorted(by: { simd_distance($0.middle, eye) > simd_distance($1.middle, eye) }) {
      let kind = look.glass
      var glass = ShaderGlass(
        middle: SIMD4(weight.middle, heat), across: SIMD4(weight.across, 0), up: SIMD4(weight.turn.act(SIMD3(0, 0, 1)), weight.radius), half: SIMD4(weight.half, 0),
        low: SIMD4(kind.low, kind.gain), high: SIMD4(kind.high, kind.solid), clear: SIMD4(kind.clear, 0),
        deep: SIMD4(kind.deep, kind.glow), warm: SIMD4(kind.warm, kind.tint), rim: SIMD4(kind.rim * kind.rimGain, 0),
        kind: SIMD4(kind.rough, kind.shine, kind.inside, kind.insideRoom))
      // A stack is drawn plate by plate, the farthest first, each with what it holds of the warmth.
      let height = simd_dot(eye - weight.middle, weight.turn.act(SIMD3(0, 0, 1))) + (weight.shell.box?.center[2] ?? 0)
      let plates = weight.shell.plates.isEmpty ? [(firstIndex: weight.shell.firstIndex, indexCount: weight.shell.indexCount, from: -Float.infinity, to: Float.infinity)] : weight.shell.plates
      for plate in plates.sorted(by: { max($0.from - height, height - $0.to) > max($1.from - height, height - $1.to) }) {
        let low = weight.shell.box?.center[2] ?? 0
        glass.reach = SIMD4(max(plate.from - low, -10), min(plate.to - low, 10), 0, 0)
        encoder.setFragmentBytes(&glass, length: MemoryLayout<ShaderGlass>.stride, index: 1)
        func side(_ cull: MTLCullMode) {
          encoder.setRenderPipelineState(tools.glass)
          encoder.setCullMode(cull)
          encoder.drawIndexedPrimitives(type: .triangle, indexCount: plate.indexCount, indexType: .uint32, indexBuffer: scene.index, indexBufferOffset: plate.firstIndex * 4)
        }
        side(.front)
        if let core = weight.core, heat > 0 {
          encoder.setRenderPipelineState(tools.core)
          encoder.setCullMode(.back)
          draw(core)
        }
        side(.back)
      }
    }
    encoder.endEncoding()

    let last = MTLRenderPassDescriptor()
    last.colorAttachments[0].texture = output
    last.colorAttachments[0].loadAction = .clear
    last.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0)
    last.colorAttachments[0].storeAction = .store
    guard let page = command.makeRenderCommandEncoder(descriptor: last) else { return }
    if look.grounded, let texture = scene.floorTexture {
      page.setRenderPipelineState(tools.floor)
      page.setVertexBytes(&world, length: length, index: 0)
      page.setFragmentBytes(&world, length: length, index: 0)
      var count = UInt32(scene.floorShades), size = SIMD2(Float(output.width), Float(output.height))
      let shades = moment.floor.isEmpty ? [0] : moment.floor
      page.setFragmentBytes(shades, length: shades.count * 4, index: 1)
      page.setFragmentBytes(&count, length: 4, index: 2)
      page.setFragmentBytes(&size, length: 8, index: 3)
      page.setFragmentTexture(texture, index: 0)
      page.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
    }
    page.setRenderPipelineState(tools.page)
    page.setFragmentTexture(target.figure, index: 0)
    // Closer in, it runs out of the picture: it fades there, and is not cut.
    var edge = SIMD3(1 / Float(output.width), 1 / Float(output.height), min(1, max(0, gaze.zoom - 1) * 5))
    page.setFragmentBytes(&edge, length: MemoryLayout<SIMD3<Float>>.stride, index: 0)
    page.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    page.endEncoding()
  }

  /// What each lamp sees of the figure, then how much of each lamp every point sees.
  private func shade(_ command: MTLCommandBuffer, _ world: inout ShaderWorld, _ lamps: [ShaderLamp]) {
    for (slice, lamp) in lamps.enumerated() {
      let pass = MTLRenderPassDescriptor()
      pass.depthAttachment.texture = shadows
      pass.depthAttachment.slice = slice
      pass.depthAttachment.loadAction = .clear
      pass.depthAttachment.clearDepth = 1
      pass.depthAttachment.storeAction = .store
      guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
      var lamp = lamp
      encoder.setRenderPipelineState(tools.cast)
      encoder.setDepthStencilState(tools.solid)
      encoder.setCullMode(.none)
      encoder.setVertexBytes(&lamp, length: MemoryLayout<ShaderLamp>.stride, index: 0)
      encoder.setVertexBuffer(at, offset: 0, index: 1)
      for part in scene.parts where part.material.isSolid {
        encoder.drawIndexedPrimitives(type: .triangle, indexCount: part.indexCount, indexType: .uint32, indexBuffer: scene.index, indexBufferOffset: part.firstIndex * 4)
      }
      encoder.endEncoding()
    }
    guard let encoder = command.makeComputeCommandEncoder() else { return }
    encoder.setComputePipelineState(tools.reach)
    encoder.setBytes(&world, length: MemoryLayout<ShaderWorld>.stride, index: 0)
    for (index, buffer) in [at, face, raw, scene.under].enumerated() { encoder.setBuffer(buffer, offset: 0, index: index + 1) }
    encoder.setTexture(shadows, index: 0)
    let threads = MTLSize(width: scene.vertices, height: 1, depth: 1)
    encoder.dispatchThreads(threads, threadsPerThreadgroup: MTLSize(width: tools.reach.threadExecutionWidth, height: 1, depth: 1))
    encoder.setComputePipelineState(tools.spread)
    for (index, buffer) in [at, raw, scene.index, scene.fanStart, scene.fan, face, reach].enumerated() { encoder.setBuffer(buffer, offset: 0, index: index) }
    encoder.dispatchThreads(threads, threadsPerThreadgroup: MTLSize(width: tools.spread.threadExecutionWidth, height: 1, depth: 1))
    encoder.endEncoding()
  }

  private func pose(_ command: MTLCommandBuffer) {
    guard let encoder = command.makeComputeCommandEncoder() else { return }
    var shape = SIMD4<UInt32>(UInt32(scene.vertices), UInt32(scene.fixes), UInt32(scene.opens), 0)
    encoder.setComputePipelineState(tools.pose)
    encoder.setBytes(&shape, length: 16, index: 0)
    for (index, buffer) in [scene.rest, scene.joints, scene.weights, scene.blend].enumerated() { encoder.setBuffer(buffer, offset: 0, index: index + 1) }
    // Past what fits inline when a lift has many nodes.
    let skin = moment.skin.withUnsafeBytes { tools.device.makeBuffer(bytes: $0.baseAddress!, length: $0.count, options: .storageModeShared) }
    encoder.setBuffer(skin, offset: 0, index: 5)
    encoder.setBuffer(scene.fixBasis, offset: 0, index: 6)
    encoder.setBytes(moment.fix, length: moment.fix.count * 4, index: 7)
    encoder.setBuffer(scene.openMean, offset: 0, index: 8)
    encoder.setBuffer(scene.openBasis, offset: 0, index: 9)
    encoder.setBytes(moment.open, length: moment.open.count * 4, index: 10)
    encoder.setBuffer(at, offset: 0, index: 11)
    let threads = MTLSize(width: scene.vertices, height: 1, depth: 1)
    encoder.dispatchThreads(threads, threadsPerThreadgroup: MTLSize(width: tools.pose.threadExecutionWidth, height: 1, depth: 1))

    encoder.setComputePipelineState(tools.face)
    for (index, buffer) in [at, scene.index, scene.fanStart, scene.fan, face].enumerated() { encoder.setBuffer(buffer, offset: 0, index: index) }
    encoder.dispatchThreads(threads, threadsPerThreadgroup: MTLSize(width: tools.face.threadExecutionWidth, height: 1, depth: 1))
    encoder.endEncoding()
  }
}
