import ExpoModulesCore
import UIKit

public class HyperSharesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperShares")
    View(HyperSharesView.self) {
      Prop("shares") { (v: HyperSharesView, value: [Double]) in v.shares = value }
      Prop("chosen") { (v: HyperSharesView, value: Int) in v.chosen = value }
      Prop("orb") { (v: HyperSharesView, value: [Double]) in v.orb = value }
      Prop("active") { (v: HyperSharesView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperSharesView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperSharesView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperSharesView) in view.update() }
    }
  }
}

/// A day's calories as one orb, with a layer for each part of them.
final class HyperSharesView: LiveGlassView {
  /// Protein, carbs and fat, each as its part of the calories. Less than all of them leaves the crown empty.
  var shares: [Double] = []
  /// The one being changed, 3 for all of them at once, or -1.
  var chosen = -1
  /// Where the orb stands: its middle and its radius, in points.
  var orb: [Double] = []

  private static let shared = GlassPen("shares", source: sharesSource, vertex: "sharesVertex", fragment: "sharesFragment")
  private var loaded: GlassPen?
  private var goal = SIMD3<Double>(), shown = SIMD3<Double>(), speed = SIMD3<Double>()
  /// It fills the first time there is something to fill it with.
  private var full = 0.0, fullSpeed = 0.0
  private var lit = SIMD3<Double>()
  /// The layers rock when they are moved, and come to rest.
  private var sway = 0.0, swaySpeed = 0.0, tops = SIMD3<Double>(repeating: -1)

  override var pen: GlassPen? { loaded }
  override var resting: Float { 30 }
  override func load() -> (() -> Void)? {
    guard let pen = Self.shared else { return nil }
    return { [weak self] in self?.loaded = pen }
  }

  override func prepare() {
    let parts = (0..<3).map { $0 < shares.count && shares[$0].isFinite ? max(0, shares[$0]) : 0 }
    // More than all of the calories still only fills it.
    let whole = max(1, parts.reduce(0, +))
    let next = SIMD3(parts[0], parts[1], parts[2]) / whole
    if goal == .zero { shown = next }
    if next != .zero { goal = next } else if goal != .zero { goal = .zero }
  }

  /// How high glass stands in an orb when it takes up this much of its face, from -1 to 1.
  private static func height(_ share: Double) -> Double {
    var low = -1.0, high = 1.0
    for _ in 0..<26 {
      let h = (low + high) / 2
      if (h * (1 - h * h).squareRoot() + asin(h)) / .pi + 0.5 < share { low = h } else { high = h }
    }
    return (low + high) / 2
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let pen = loaded, orb.count == 3 else { return nil }
    let wanted = SIMD3<Double>((0..<3).map { chosen < 0 ? 0 : chosen == 3 ? 0.35 : chosen == $0 ? 1 : -1 })
    let brim = goal == .zero ? 0.0 : 1
    var moving = false
    if still {
      (shown, speed, full, fullSpeed, lit, sway, swaySpeed) = (goal, .zero, brim, 0, wanted, 0, 0)
    } else {
      // Small steps keep the springs steady when a frame comes late.
      let steps = max(1, Int((dt / 0.008).rounded(.up))), h = dt / Double(steps)
      for _ in 0..<steps where dt > 0 {
        speed += ((goal - shown) * 300 - speed * 27) * h
        shown += speed * h
        fullSpeed += ((brim - full) * 30 - fullSpeed * 9.6) * h
        full += fullSpeed * h
        let push = 26 * (speed.x - speed.z) + 5 * fullSpeed
        swaySpeed += (push - sway * 52 - swaySpeed * 3.4) * h
        sway += swaySpeed * h
      }
      lit += (wanted - lit) * (1 - exp(-dt * 12))
      let off = max(abs(goal - shown).max(), abs(speed).max() * 0.1, abs(brim - full), abs(fullSpeed) * 0.1)
      if off < 0.0004 { (shown, speed, full, fullSpeed) = (goal, .zero, brim, 0) } else { moving = true }
      if abs(wanted - lit).max() < 0.004 { lit = wanted } else { moving = true }
      if abs(sway) + abs(swaySpeed) * 0.1 < 0.004 { (sway, swaySpeed) = (0, 0) } else { moving = true }
    }
    let part = shown * min(1, max(0, full)), all = part.x + part.y + part.z
    tops = SIMD3(all > 0.998 ? 1.2 : all < 0.002 ? -1.2 : Self.height(all), Self.height(part.z + part.y), Self.height(part.z))
    if part.z + part.y < 0.001 { tops.y = -1.2 }
    if part.z < 0.001 { tops.z = -1.2 }

    let scale = Double(traitCollection.displayScale)
    let uniforms = [orb[0] * scale, orb[1] * scale, orb[2] * scale, scale, clock, light ? 1 : 0, contrast ? 1 : 0, min(0.6, max(-0.6, sway))].map { Float($0) }
    // The light around it comes most from the layer that is lit.
    let crown = min(1, max(-1, tops.x)), middles = SIMD3((crown + max(-1, tops.y)) / 2, (max(-1, tops.y) + max(-1, tops.z)) / 2, (max(-1, tops.z) - 1) / 2)
    let glow = lit.x > 0.5 ? middles.x : lit.y > 0.5 ? middles.y : lit.z > 0.5 ? middles.z : 0
    let each = [SIMD4<Float>(Float(lit.x), Float(lit.y), Float(lit.z), Float(glow)), SIMD4<Float>(Float(tops.x), Float(tops.y), Float(tops.z), Float(chosen >= 0 && chosen < 3 ? max(0, lit.max()) : 0))]
    return (moving, { pen.draw($0, uniforms: uniforms, each: each) })
  }
}

private func abs(_ v: SIMD3<Double>) -> SIMD3<Double> { v.replacing(with: -v, where: v .< 0) }
