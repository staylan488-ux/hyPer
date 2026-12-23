import ExpoModulesCore
import Metal
import UIKit

public class HyperShelfModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperShelf")
    View(HyperShelfView.self) {
      Prop("pieces") { (v: HyperShelfView, value: String) in v.pieces = value }
      Prop("scene") { (v: HyperShelfView, value: String) in v.scene = value }
      Prop("floor") { (v: HyperShelfView, value: Double) in v.floor = value }
      Prop("open") { (v: HyperShelfView, value: Double) in v.open = value }
      Prop("at") { (v: HyperShelfView, value: Double) in v.at = value }
      Prop("origin") { (v: HyperShelfView, value: Double) in v.origin = value }
      Prop("pullX") { (v: HyperShelfView, value: Double) in v.pull.x = value }
      Prop("pullY") { (v: HyperShelfView, value: Double) in v.pull.y = value }
      Prop("active") { (v: HyperShelfView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperShelfView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperShelfView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperShelfView) in view.update() }
    }
  }
}

/// A workout, a run or a swim, and everywhere it stands. In points.
private struct ShelfPiece: Decodable {
  let id: String
  /// Its place in the row of pieces up close.
  let slot: Int
  let pebble: Bool
  /// Left, top, width and height on its week's shelf, and in the month along the bottom.
  let shelf: SIMD4<Double>, strip: SIMD4<Double>
  /// Width and height up close.
  let big: SIMD2<Double>
  /// Up close it has a layer for each set, out of `total`; small, one for each movement.
  let tones: [Int], total: Int, lit: [Int], small: [Int], smallLit: [Int]
  /// 1 just trained, 0 cold.
  let warmth: Double
}

/// As the shader's `Piece`.
private struct Quad {
  var rect: SIMD4<Float>, kind: SIMD4<Float>, look: SIMD4<Float>, more: SIMD4<Float>
}

private func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
private func sat(_ x: Double) -> Double { min(1, max(0, x)) }
private func ramp(_ from: Double, _ to: Double, _ x: Double) -> Double {
  let t = sat((x - from) / (to - from))
  return t * t * (3 - 2 * t)
}

/// A month of training as glass. `open` takes it from its shelves to one piece up close with the month
/// folded into a strip under it, and `at` is which piece that is. The page moves both, with its words.
final class HyperShelfView: LiveGlassView {
  /// The pieces, as JSON: `open` and `at` bring every prop here again many times a second, and one string is cheap to bring.
  var pieces = "" { didSet { changed = changed || pieces != oldValue } }
  var scene = "" { didSet { changed = changed || scene != oldValue } }
  var floor = 0.0
  var open = 0.0 { didSet { if open != oldValue { stirred = clock } } }
  var at = 0.0 { didSet { if at != oldValue { stirred = clock } } }
  /// The top of the screen in this view, which scrolls with its page: the piece up close stays with the screen.
  var origin = 0.0
  /// How far a finger has pulled the piece from its place.
  var pull = SIMD2(0.0, 0.0) { didSet { if pull != oldValue { stirred = clock } } }

  private struct Standing {
    var piece: ShelfPiece
    var shelf: SIMD4<Double>, strip: SIMD4<Double>
    /// 0 not there yet, 1 standing. It goes the same way when it is deleted.
    var here = 0.0, kept = 0.0, warmth = 0.0
    var from: Double
    var leaving = false
    /// Where its tones start in the buffer: up close, then small.
    var tones = 0, small = 0
  }

  private static let shared = GlassPen("shelf", source: shelfSource, vertex: "shelfVertex", fragment: "shelfFragment", over: true)
  private var loaded: GlassPen?
  private var standing: [Standing] = []
  private var tones: MTLBuffer?
  private var changed = false, shownScene: String?
  private var stirred = 0.0
  private var cleared = false
  private let quadBuffer = ScratchBuffer()

  override var pen: GlassPen? { loaded }
  override var resting: Float { 30 }
  override var keepsAnimating: Bool { !standing.isEmpty || changed }
  override var needsFrame: Bool { !standing.isEmpty || !cleared }
  override func surfaceResized() { cleared = false }
  override func load() -> (() -> Void)? {
    guard let pen = Self.shared else { return nil }
    return { [weak self] in self?.loaded = pen }
  }

  override func prepare() {
    guard changed, let loaded else { return }
    changed = false
    let pieces = (try? JSONDecoder().decode([ShelfPiece].self, from: Data(self.pieces.utf8))) ?? []
    // Another month is another set of pieces. Within one, a piece that has gone leaves its shelf.
    var known = scene == shownScene ? Dictionary(standing.map { ($0.piece.id, $0) }, uniquingKeysWith: { first, _ in first }) : [:]
    shownScene = scene
    var arriving = 0.0
    var next = pieces.map { piece -> Standing in
      if var old = known.removeValue(forKey: piece.id) {
        (old.piece, old.leaving) = (piece, false)
        return old
      }
      arriving += 1
      // They come up one after another; a piece already up close is simply there.
      return Standing(piece: piece, shelf: piece.shelf, strip: piece.strip, here: open > 0.5 && standing.isEmpty ? 1 : 0, warmth: piece.warmth, from: clock + arriving * 0.022)
    }
    for var gone in known.values where gone.here > 0 {
      gone.leaving = true
      next.append(gone)
    }
    var bytes: [UInt8] = []
    func keep(_ tones: [Int], _ lit: [Int]) -> Int {
      let start = bytes.count
      for (layer, tone) in tones.prefix(127).enumerated() { bytes.append(UInt8(clamping: tone) & 127 | (lit.contains(layer) ? 128 : 0)) }
      bytes.append(0)
      return start
    }
    for index in next.indices {
      next[index].tones = keep(next[index].piece.tones, next[index].piece.lit)
      next[index].small = keep(next[index].piece.small, next[index].piece.smallLit)
    }
    standing = next
    if !standing.isEmpty { cleared = false }
    // Room past the last one, as the shader may look a layer ahead.
    bytes += [UInt8](repeating: 0, count: 8)
    tones = loaded.device.makeBuffer(bytes: bytes, length: bytes.count)
  }

  /// Every piece on its way to where it should be. Returns whether any still is.
  private func settle(_ dt: Double, still: Bool) -> Bool {
    var moving = false
    for index in standing.indices {
      let piece = standing[index].piece, there = standing[index].leaving ? 0.0 : 1, lit = piece.lit.isEmpty ? 0.0 : 1
      if still {
        (standing[index].here, standing[index].kept, standing[index].warmth) = (there, lit, piece.warmth)
        (standing[index].shelf, standing[index].strip) = (piece.shelf, piece.strip)
        continue
      }
      func follow(_ value: inout Double, _ goal: Double, _ pace: Double) {
        guard value != goal else { return }
        value += (goal - value) * (1 - exp(-dt * pace))
        if abs(goal - value) < 0.003 { value = goal } else { moving = true }
      }
      if clock >= standing[index].from { follow(&standing[index].here, there, 9) } else { moving = true }
      // A best warms up once the piece is standing.
      if standing[index].here > 0.8 || lit == 0 { follow(&standing[index].kept, lit, 2.4) }
      follow(&standing[index].warmth, piece.warmth, 1.5)
      for axis in 0..<4 {
        follow(&standing[index].shelf[axis], piece.shelf[axis], 13)
        follow(&standing[index].strip[axis], piece.strip[axis], 13)
      }
    }
    standing.removeAll { $0.leaving && $0.here < 0.01 }
    return moving
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let pen = loaded else { return nil }
    let moving = settle(dt, still: still) || (!standing.isEmpty && clock - stirred < 0.3)
    let scale = Double(traitCollection.displayScale)
    let quads = arrange(width: size.width / scale, scale: scale)
    if quads.isEmpty {
      guard !cleared else { return nil }
      cleared = true
      return (false, { layer in pen.paint(layer, clear: true) { _ in } })
    }
    cleared = false
    let page = SIMD4(Float(size.width), Float(size.height), light ? 1 : 0, 0), tones = self.tones
    let buffer = quadBuffer
    return (moving, { layer in
      pen.paint(layer, clear: true) { encoder in
        guard let tones,
              buffer.bind(quads, device: pen.device, encoder: encoder, vertex: 1, fragment: 1) else { return }
        encoder.setVertexBytes([page], length: MemoryLayout<SIMD4<Float>>.stride, index: 0)
        encoder.setFragmentBytes([page], length: MemoryLayout<SIMD4<Float>>.stride, index: 0)
        encoder.setFragmentBuffer(tones, offset: 0, index: 2)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: quads.count)
      }
    })
  }

  // MARK: - Where everything is

  /// How far apart the pieces up close stand, and how much quieter the ones beside the chosen one are.
  private static let reach = 172.0
  private static let cool = SIMD3<Float>(0.52, 0.58, 0.68), warm = SIMD3<Float>(0.80, 0.36, 0.17), sun = SIMD3<Float>(1, 0.62, 0.36)

  private func arrange(width: Double, scale: Double) -> [Quad] {
    var quads: [Quad] = []
    let e = open, near = sat(e)
    // The shelves go first, the strip comes last, and each piece crosses between them.
    let shelves = 1 - ramp(0.02, 0.42, e), strips = ramp(0.55, 0.98, e)
    let front = Int(at.rounded()), chosen = standing.firstIndex { $0.piece.slot == front && !$0.leaving }
    let ground = floor + origin

    func glow(_ x: Double, _ y: Double, _ rx: Double, _ ry: Double, _ color: SIMD3<Float>, _ strength: Double) {
      guard strength > 0.004 else { return }
      quads.append(Quad(rect: SIMD4(Float((x - rx) * scale), Float((y - ry) * scale), Float(rx * 2 * scale), Float(ry * 2 * scale)),
                        kind: SIMD4(2, 1, 0, 0), look: SIMD4(color, Float(strength)), more: .zero))
    }
    func put(_ one: Standing, _ r: SIMD4<Double>, close: Bool, solid: Double, depth: Double = 0, shine: Double = 0) {
      guard solid > 0.004, r.z > 0.5, r.w > 0.5 else { return }
      let piece = one.piece, small = Double(piece.small.count)
      let level = close ? Double(piece.tones.count) : small, total = close ? Double(max(piece.total, piece.tones.count)) : max(1, small)
      quads.append(Quad(
        rect: SIMD4<Float>(r * scale),
        kind: SIMD4(piece.pebble ? 1 : 0, Float(solid), Float(depth * scale), Float(shine)),
        look: SIMD4(Float(level), Float(total), Float(one.kept * one.kept * (3 - 2 * one.kept)), Float(one.warmth)),
        more: SIMD4(Float(close ? one.tones : one.small), close ? 0 : contrast ? 0.4 : light ? 0.34 : 0.64, Float(clock + Double(abs(piece.id.hashValue % 97))), 0)))
    }

    for one in standing where one.warmth > 0 && !one.piece.pebble {
      glow(one.shelf.x + one.shelf.z / 2, one.shelf.y + one.shelf.w / 2 + 8, 58, 58, light ? Self.sun : Self.warm, 0.40 * shelves * one.warmth * one.here)
    }
    if let chosen, strips > 0 {
      let one = standing[chosen], hot = one.piece.pebble ? 0 : one.warmth
      let tint = light ? SIMD3<Float>(1, 1, 1) : SIMD3(0.7, 0.76, 0.86)
      glow(one.strip.x + one.strip.z / 2, one.strip.y + one.strip.w - 10 + origin, 26, 26, hot > 0 ? (light ? Self.sun : Self.warm) : tint, 0.55 * strips)
    }

    // Every piece keeps its place in the month, on its shelf or in the strip.
    let home = max(1, standing.count)
    for (index, one) in standing.enumerated() {
      let lag = Double(index) / Double(home) * 0.10, crossed = ramp(0, 1, (e - lag) / (1 - lag)), mine = index == chosen
      var to = one.strip
      to.y += origin
      var r = one.shelf + (to - one.shelf) * crossed
      // It grows up from the shelf as it arrives, and sinks back into it when it goes.
      let grown = 0.72 + 0.28 * one.here
      r = SIMD4(r.x + r.z * (1 - grown) / 2, r.y + r.w * (1 - grown), r.z * grown, r.w * grown)
      let rest = one.warmth > 0 || contrast ? 1 : light ? 0.9 : 0.84
      let solid = mix(rest, mine ? 1 : contrast ? 0.85 : 0.62, near) * one.here
      let lifted = mine && e > 0.002
      put(one, r, close: false, solid: solid * (lifted ? ramp(0.60, 1, e) : 1), depth: lifted ? 0 : 11 * shelves, shine: (light ? 0.16 : 0.26) * shelves)
    }

    guard e > 0.002 else { return quads }
    // The pieces up close, the furthest first.
    var hot = 0.0, seen = 0.0
    for one in standing {
      let near = one.here * max(0, 1 - abs(at - Double(one.piece.slot)))
      seen += near
      hot += one.piece.pebble ? 0 : one.warmth * near
    }
    // The light is on what stands in it: with nothing there, it is off.
    let tall = chosen.map { standing[$0].piece.big.y } ?? 200, lamp = ramp(0.3, 1, e) * min(1, seen)
    glow(width / 2, ground - tall / 2, 230, 250, light ? SIMD3(1, 1, 1) : Self.cool, (light ? 0.8 : 0.20) * lamp * (1 - min(1, hot)))
    glow(width / 2, ground - tall + 50, 230, 210, light ? Self.sun : Self.warm, 0.30 * lamp * min(1, hot))
    let pulled = max(abs(pull.x), abs(pull.y)), held = 1 - min(0.18, pulled / 1400)
    for (index, one) in standing.enumerated().sorted(by: { abs(at - Double($0.1.piece.slot)) > abs(at - Double($1.1.piece.slot)) }) {
      let away = Double(one.piece.slot) - at, m = abs(away)
      guard m < 2.9 else { continue }
      let s = (m < 1 ? mix(1, 0.72, m) : mix(0.72, 0.50, min(1, m - 1)))
      let quiet = m < 1 ? mix(1, contrast ? 0.7 : 0.46, m) : m < 2 ? mix(contrast ? 0.7 : 0.46, 0.16, m - 1) : 0.16 * max(0, 3 - m)
      let across = (away < 0 ? -1.0 : 1) * (m < 1 ? Self.reach * m : Self.reach + (m - 1) * 104)
      let w = one.piece.big.x * s, h = one.piece.big.y * s, foot = ground - (1 - s) * 44
      let place = SIMD4(width / 2 + across - w / 2, foot - h, w, h)
      if index == chosen {
        var q = one.shelf + (place - one.shelf) * e
        // It comes up off its shelf before it settles on the floor.
        q.y -= 26 * sin(.pi * near) * (1 - near * 0.4)
        q = SIMD4(q.x + q.z * (1 - held) / 2 + pull.x, q.y + q.w * (1 - held) + pull.y, q.z * held, q.w * held)
        let fine = one.piece.pebble ? ramp(0, 0.3, e) : ramp(0.10, 0.55, e)
        if fine < 1 { put(one, q, close: false, solid: one.here) }
        put(one, q, close: true, solid: fine * quiet * one.here, depth: 70 * s, shine: 0.34 * ramp(0.6, 1, e) * (1 - min(1, pulled / 90)))
      } else {
        let come = ramp(0.35, 0.95, e) * (1 - min(0.8, pulled / 260))
        var r = place
        r.x += (1 - come) * (away < 0 ? -60 : 60)
        put(one, r, close: true, solid: quiet * come * one.here, depth: 52 * s, shine: 0.34)
      }
    }
    return quads
  }
}
