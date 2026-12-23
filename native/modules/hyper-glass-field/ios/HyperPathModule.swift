import ExpoModulesCore
import UIKit

public class HyperPathModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperPath")
    View(HyperPathView.self) {
      Prop("stone") { (v: HyperPathView, value: Double) in v.stone = value }
      Prop("cut") { (v: HyperPathView, value: Int) in v.cut = value }
      Prop("heat") { (v: HyperPathView, value: Int) in v.heat = value }
      Prop("stage") { (v: HyperPathView, value: [Double]) in v.stage = value }
      Prop("active") { (v: HyperPathView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperPathView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperPathView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperPathView) in view.update() }
    }
  }
}

/// The run ahead as a path of glass: whole, or cut into stones, and hot once the run is under way.
final class HyperPathView: LiveGlassView {
  /// How long a stone is, along the path.
  var stone = 2.4
  /// 0 whole, 1 cut into stones all the way, 2 with only the first cut made: the rest are the runner's.
  var cut = 0
  /// 0 cold, 1 still warm underfoot from a run that was interrupted, 2 the run has started: heat runs off along it.
  var heat = 0
  /// The horizon and where it dims underfoot, from the top, and how near things look, all in points; then how
  /// much of it still shows past there.
  var stage: [Double] = []

  private static let shared = GlassPen("path", source: pathSource, vertex: "pathVertex", fragment: "pathFragment")
  private var loaded: GlassPen?
  private var long: Double?, speed = 0.0
  private var cuts = -1.0, front = 0.0, hot = 0.0
  /// Seconds since the heat set off.
  private var away = 0.0
  /// Where it stands, and where it stood when the run started: from there it opens out to the new stage.
  private var place: SIMD4<Double>?, left: SIMD4<Double>?
  /// How far the run has carried you along it.
  private var gone = 0.0

  /// The path is out of sight past here, so the cuts and the heat need go no further.
  private static let far = 24.0

  private static func ease(_ x: Double) -> Double {
    let t = min(1, max(0, x))
    return t * t * t * (t * (t * 6 - 15) + 10)
  }

  override var pen: GlassPen? { loaded }
  override var resting: Float { 30 }
  override func load() -> (() -> Void)? {
    guard let pen = Self.shared else { return nil }
    return { [weak self] in self?.loaded = pen }
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let pen = loaded, stage.count == 4, stone.isFinite, stone > 0.2 else { return nil }
    let stand = SIMD4(stage[0], stage[1], stage[2], stage[3])
    // A cut is wide open this far behind the last of them.
    let reach = cut == 1 ? Self.far : cut == 2 ? 1.75 + stone + 1.6 : -1
    var length = long ?? stone, at = place ?? stand
    var moving = false
    if still {
      (length, speed, cuts, at) = (stone, 0, reach, stand)
      (left, gone) = (nil, 0)
      (hot, front, away) = heat == 2 ? (1, 60, 0) : heat == 1 ? (0.85, 2.15, 0) : (0, 0, 0)
    } else if dt > 0 {
      // Small steps keep the spring steady when a frame comes late.
      let steps = max(1, Int((dt / 0.008).rounded(.up))), h = dt / Double(steps)
      for _ in 0..<steps {
        speed += ((stone - length) * 81 - speed * 16.2) * h
        length += speed * h
        // They run off ahead of you, faster as they go, and heal the same way back.
        if cuts < reach { cuts = min(reach, cuts + (8 + 2.4 * max(0, cuts)) * h) } else { cuts = max(reach, cuts - (12 + 3 * max(0, cuts)) * h) }
        if heat == 2 {
          away += h
          front = min(60, front + (2.2 + 27 * pow(away, 1.15)) * h)
          gone += 2.7 * Self.ease(away / 1.3) * h
        }
      }
      if heat != 2 {
        (left, away, gone) = (nil, 0, 0)
        // It is there from the start, or it cools where it lies.
        if heat == 1 { front = 2.15 } else if hot < 0.01 { front = 0 }
      }
      let warm = heat == 2 ? 1 : heat == 1 ? 0.85 : 0
      hot += (warm - hot) * (1 - exp(-dt * (heat == 2 ? 14 : 5)))
      if heat == 2 {
        // Underfoot comes up first, so no edge is left where the words were.
        let from = left ?? at
        left = from
        at = from + (stand - from) * Self.ease(away / 1.15)
        at.w = from.w + (stand.w - from.w) * Self.ease(away / 0.4)
      } else {
        at += (stand - at) * (1 - exp(-dt * 11))
      }
      if Swift.abs(stone - length) + Swift.abs(speed) * 0.1 < 0.002 { (length, speed) = (stone, 0) } else { moving = true }
      if Swift.abs(warm - hot) < 0.004 { hot = warm } else { moving = true }
      let shift = stand - at
      if max(Swift.abs(shift.x), Swift.abs(shift.y), Swift.abs(shift.z)) < 0.2 { at = stand } else { moving = true }
      if cuts != reach || heat == 2 { moving = true }
    }
    (long, place) = (length, at)
    let filled = heat != 2 ? 0 : still ? 1 : Self.ease(away / 1.15)
    let uniforms = [
      1 / Double(traitCollection.displayScale), Double(bounds.width) / 2, at.x, at.z, at.y, clock, light ? 1 : 0, contrast ? 1 : 0, length,
      // Cut all the way to where it is lost from sight, however far you have come.
      cut == 1 ? cuts + gone : cuts, front, hot, gone, filled, at.w,
    ].map { Float($0) }
    return (moving, { layer in
      pen.paint(layer) { encoder in
        encoder.setFragmentBytes(uniforms, length: uniforms.count * MemoryLayout<Float>.stride, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
      }
    })
  }
}
