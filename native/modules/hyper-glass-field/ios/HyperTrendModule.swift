import ExpoModulesCore
import UIKit

public class HyperTrendModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperTrend")
    View(HyperTrendView.self) {
      Prop("line") { (v: HyperTrendView, value: [Double]) in v.line = value.map { $0.isFinite ? min(1, max(0, $0)) : 0.5 } }
      Prop("marks") { (v: HyperTrendView, value: [Double]) in v.marks = value }
      Prop("lit") { (v: HyperTrendView, value: Bool) in v.lit = value }
      Prop("revision") { (v: HyperTrendView, value: Int) in v.revision = value }
      Prop("active") { (v: HyperTrendView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperTrendView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperTrendView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperTrendView) in view.update() }
    }
  }
}

/// A trend as the lit top of a bed of layered glass, with the readings it came from.
final class HyperTrendView: LiveGlassView {
  /// A day each, the oldest first, from 0 at the lowest to 1 at the highest: the trend, and the reading or a negative number for none.
  var line: [Double] = [], marks: [Double] = []
  /// Whether there is anything to be hot: false before the first reading.
  var lit = false
  /// Increments only when the person saves a brand-new weigh-in.
  var revision = 0

  /// As many days as one draw takes.
  private static let most = 240
  private static let shared = GlassPen("trend", source: trendSource, vertex: "trendVertex", fragment: "trendFragment")
  private var loaded: GlassPen?
  /// Trend, reading and how much of a reading each day has, on their way to what the page says.
  private var shown: [SIMD3<Double>] = []
  private var goal: [SIMD3<Double>] = []
  private var glow = 0.0, flare = 0.0
  /// When it was first seen: it settles into its shape, the oldest days first.
  private var seen: Double?
  private var shownRevision: Int?

  override var pen: GlassPen? { loaded }
  override func load() -> (() -> Void)? {
    guard let pen = Self.shared else { return nil }
    return { [weak self] in self?.loaded = pen }
  }

  override func prepare() {
    let next = line.suffix(Self.most).enumerated().map { index, level in
      let place = index + max(0, line.count - Self.most)
      let mark = place < marks.count && marks[place].isFinite ? marks[place] : -1
      return SIMD3(level, mark < 0 ? level : min(1, mark), mark < 0 ? 0 : 1)
    }
    // Only a newly saved weigh-in flares; deletions, corrections and refreshes settle quietly.
    let logged = shownRevision.map { revision > $0 } ?? false
    if shownRevision != revision { shownRevision = revision }
    if logged, lit { flare = 1 }
    guard next != goal else { return }
    if !shown.isEmpty, next.count != shown.count, !next.isEmpty {
      // A day more or less: what is shown keeps its shape across the new days.
      let old = shown
      shown = next.indices.map { index in
        let place = next.count > 1 ? Double(index) / Double(next.count - 1) * Double(old.count - 1) : Double(old.count - 1)
        let low = Int(place), high = min(old.count - 1, low + 1)
        return SIMD3(old[low].x + (old[high].x - old[low].x) * (place - Double(low)), next[index].y, 0)
      }
    }
    goal = next
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let pen = loaded, !goal.isEmpty else { return nil }
    if seen == nil { seen = clock }
    if still {
      (shown, glow, flare) = (goal, lit ? 1 : 0, 0)
    } else if shown.count != goal.count {
      let middle = goal.reduce(0) { $0 + $1.x } / Double(goal.count)
      shown = goal.map { SIMD3(middle, $0.y, 0) }
    }
    let age = clock - (seen ?? clock)
    var moving = false
    for index in shown.indices where shown[index] != goal[index] {
      // Each day gathers pace a moment after the one before, so the line stays smooth on its way.
      let ramp = min(1, max(0, (age - 0.35 * Double(index) / Double(shown.count)) / 0.6)), pace = ramp * ramp * (3 - 2 * ramp)
      let line = 1 - exp(-dt * 3.8 * pace), ease = SIMD3(line, line, 1 - exp(-dt * 2.4 * pace))
      shown[index] += (goal[index] - shown[index]) * ease
      let left = goal[index] - shown[index]
      if max(abs(left.x), abs(left.y), abs(left.z)) < 0.002 { shown[index] = goal[index] } else { moving = true }
    }
    let warm = lit ? 1.0 : 0
    glow += (warm - glow) * (age > 0.3 ? 1 - exp(-dt * 2.2) : 0)
    if abs(warm - glow) < 0.004 { glow = warm } else { moving = true }
    flare = flare < 0.01 ? 0 : flare * exp(-dt * 1.5)
    if flare > 0 { moving = true }

    let scale = Double(traitCollection.displayScale), tall = size.height / scale
    // Held still it is not drawn again as the page scrolls, so it keeps its plain edge.
    let hidden = still ? 0 : max(0, (window?.safeAreaInsets.top ?? 0) - convert(bounds, to: nil).minY)
    let uniforms = [size.width, size.height, scale, Double(shown.count), 0.9, clock, light ? 1 : 0, contrast ? 1 : 0, glow, flare, hidden].map { Float($0) }
    let days = shown.map { SIMD4<Float>(Float(tall * (0.27 + 0.50 * $0.x)), Float(tall * (0.27 + 0.50 * $0.y)), Float($0.z), 0) }
    return (moving, { pen.draw($0, uniforms: uniforms, each: days) })
  }
}
