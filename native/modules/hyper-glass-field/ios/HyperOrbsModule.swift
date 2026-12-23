import ExpoModulesCore
import UIKit

public class HyperOrbsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperOrbs")
    View(HyperOrbsView.self) {
      Prop("levels") { (v: HyperOrbsView, value: [Double]) in v.levels = value.map { $0.isFinite ? min(1, max(0, $0)) : 0 } }
      Prop("lit") { (v: HyperOrbsView, value: [Int]) in v.lit = value }
      Prop("over") { (v: HyperOrbsView, value: [Int]) in v.over = value }
      Prop("chosen") { (v: HyperOrbsView, value: Int) in v.chosen = value }
      Prop("gap") { (v: HyperOrbsView, value: Double) in v.gap = value }
      Prop("active") { (v: HyperOrbsView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperOrbsView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperOrbsView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperOrbsView) in view.update() }
    }
  }
}

/// A row of days as small glass orbs, the oldest first.
final class HyperOrbsView: LiveGlassView {
  /// How full each day is; which reached their target, and which went past it where that matters.
  var levels: [Double] = [], lit: [Int] = [], over: [Int] = []
  /// The day the page is talking about, or -1.
  var chosen = -1
  /// Between two of them, in points.
  var gap = 0.0

  private static let shared = GlassPen("orbs", source: orbSource, vertex: "orbVertex", fragment: "orbFragment")
  private var loaded: GlassPen?
  /// Level, ember, red and quiet for each day, on their way to what the page says.
  private var shown: [SIMD4<Double>] = []
  /// Cached circular-area heights for `shown[i].x`, avoiding per-frame binary searches at rest.
  private var heights: [Float] = [], heightsFor: [Double] = []
  /// Since the row was first seen: the days fill one after another.
  private var seen: Double?

  override var pen: GlassPen? { loaded }
  override func load() -> (() -> Void)? {
    guard let pen = Self.shared else { return nil }
    return { [weak self] in self?.loaded = pen }
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let pen = loaded, !levels.isEmpty else { return nil }
    let quietly = levels.indices ~= chosen
    let goal = levels.indices.map { SIMD4(levels[$0], lit.contains($0) ? 1.0 : 0, over.contains($0) ? 1 : 0, quietly && $0 != chosen ? 1 : 0) }
    if still {
      shown = goal
      seen = clock
    } else if shown.count != goal.count {
      shown = goal.map { SIMD4(0, 0, $0.z, $0.w) }
      seen = nil
    }
    // Pour once the row's midpoint enters the visible safe area above the tab bar.
    if seen == nil, let window {
      let rect = convert(bounds, to: window)
      if rect.midY < window.bounds.height - window.safeAreaInsets.bottom - 49 { seen = clock }
    }
    let age = seen.map { clock - $0 } ?? -1
    var moving = false
    for index in shown.indices where shown[index] != goal[index] {
      let pouring = age > Double(index) * 0.07
      let ease = SIMD4(pouring ? 1 - exp(-dt * 4.2) : 0, pouring && shown[index].x > goal[index].x * 0.8 ? 1 - exp(-dt * 3) : 0, 1, 1 - exp(-dt * 11))
      shown[index] += (goal[index] - shown[index]) * ease
      let left = goal[index] - shown[index]
      if max(abs(left.x), abs(left.y), abs(left.w)) < 0.003 { shown[index] = goal[index] } else if seen != nil || left.w != 0 { moving = true }
    }
    if heightsFor.count != shown.count {
      heightsFor = Array(repeating: -1, count: shown.count)
      heights = Array(repeating: -1.02, count: shown.count)
    }
    for index in shown.indices where heightsFor[index] != shown[index].x {
      let level = shown[index].x
      heightsFor[index] = level
      heights[index] = Float(level <= 0 ? -1.02 : level >= 1 ? 1.02 : orbFillHeight(level))
    }
    let scale = Double(traitCollection.displayScale)
    let uniforms = [size.width, size.height, Double(levels.count), gap * scale, clock, light ? 1 : 0, contrast ? 1 : 0].map { Float($0) }
    let orbs = shown.indices.map { SIMD4<Float>(heights[$0], Float(shown[$0].y), Float(shown[$0].z), Float(shown[$0].w)) }
    return (moving, { pen.draw($0, uniforms: uniforms, each: orbs) })
  }
}
