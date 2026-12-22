import ExpoModulesCore
import Metal
import UIKit

public class HyperPlanModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperPlan")
    View(HyperPlanView.self) {
      Prop("days") { (v: HyperPlanView, value: String) in v.days = value }
      Prop("scene") { (v: HyperPlanView, value: String) in v.scene = value }
      Prop("right") { (v: HyperPlanView, value: Double) in v.right = value }
      Prop("floor") { (v: HyperPlanView, value: Double) in v.floor = value }
      Prop("row") { (v: HyperPlanView, value: Double) in v.row = value }
      Prop("first") { (v: HyperPlanView, value: Double) in v.first = value }
      Prop("gap") { (v: HyperPlanView, value: Double) in v.gap = value }
      Prop("at") { (v: HyperPlanView, value: Double) in v.at = value }
      Prop("slide") { (v: HyperPlanView, value: Double) in v.slide = value }
      Prop("chosen") { (v: HyperPlanView, value: String) in v.chosen = value }
      Prop("active") { (v: HyperPlanView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperPlanView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperPlanView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperPlanView) in view.update() }
    }
  }
}

/// A day of the program, or a quick start, in points.
private struct PlanDay: Decodable {
  let id: String
  /// Its place among the days.
  let slot: Int
  /// Width and height in front, and in the row.
  let big: SIMD2<Double>, small: SIMD2<Double>
  /// Its movements from the top down, each with as many layers as it has sets.
  let runs: [Run]
  struct Run: Decodable { let key: String, count: Int }
}

/// As the shader's `Slab`.
private struct Slab {
  var rect: SIMD4<Float>, kind: SIMD4<Float>, look: SIMD4<Float>, more: SIMD4<Float>
}

/// A value on a spring: a day grows a layer as the words beside it move apart (`GROW` in lib/programDays).
private struct Sprung {
  var value: Double, speed = 0.0, goal: Double
  init(_ value: Double, goal: Double? = nil) { (self.value, self.goal) = (value, goal ?? value) }
  mutating func step(_ dt: Double, still: Bool) -> Bool {
    guard value != goal || speed != 0 else { return false }
    guard !still else { (value, speed) = (goal, 0); return false }
    // Small steps: a dropped frame must not throw it.
    let parts = max(1, Int((dt / 0.008).rounded(.up))), h = dt / Double(parts)
    for _ in 0..<parts {
      speed += (81 * (goal - value) - 14 * speed) * h
      value += speed * h
    }
    if abs(goal - value) < 0.002, abs(speed) < 0.02 { (value, speed) = (goal, 0) }
    return true
  }
}

/// The days of a program as glass. `at` is which of them is in front, and where between two; the page
/// moves it with its words. Their layers come and go by themselves when what they hold changes.
final class HyperPlanView: LiveGlassView {
  /// The days, as JSON: `at` brings every prop here again many times a second, and one string is cheap to bring.
  var days = "" { didSet { changed = changed || days != oldValue } }
  /// Another program is another set of days.
  var scene = "" { didSet { changed = changed || scene != oldValue } }
  /// The right edge of the day in front, what it stands on, and what the row stands on.
  var right = 0.0, floor = 0.0, row = 0.0
  /// The middle of the row's first place, and how far it is to the next.
  var first = 0.0, gap = 0.0
  var at = 0.0 { didSet { if at != oldValue { stirred = clock } } }
  /// How far a long row has moved along.
  var slide = 0.0
  /// The movement being changed: its layers have the light, and the row makes way for its numbers.
  var chosen = "" { didSet { if chosen != oldValue { stirred = clock } } }

  private struct Layer {
    var key: String, tone: UInt8, cast: Double
    var thick: Sprung, lit = 0.0
    var leaving: Bool { thick.goal == 0 }
  }

  private struct Standing {
    var day: PlanDay
    /// From the floor up, with the ones on their way out.
    var layers: [Layer] = []
    var tones: [String: UInt8] = [:]
    var tall: Sprung, slot: Double
    var small: SIMD2<Double>
    /// 0 not there yet, 1 standing. It goes the same way when it is removed.
    var here = 0.0
    var leaving = false
    var casts = 0.0
  }

  private static let shared = GlassPen("plan", source: planSource, vertex: "planVertex", fragment: "planFragment", over: true)
  private var loaded: GlassPen?
  private var standing: [Standing] = []
  private var changed = false, shownScene: String?
  private var stirred = 0.0, busy = 0.0

  override var pen: GlassPen? { loaded }
  override var resting: Float { 30 }
  override func load() -> (() -> Void)? {
    guard let pen = Self.shared else { return nil }
    return { [weak self] in self?.loaded = pen }
  }

  // MARK: - What each day holds

  /// As many as the shader keeps a tone for.
  private static let most = 120

  /// A movement keeps its tone for as long as it is there. A new one takes one its neighbours don't have.
  private func tone(_ runs: [PlanDay.Run], _ index: Int, in one: Standing) -> UInt8 {
    if let known = one.tones[runs[index].key] { return known }
    let beside = [index - 1, index + 1].compactMap { runs.indices.contains($0) ? one.tones[runs[$0].key] : nil }
    let free = (0..<5).map { UInt8(($0 + index) % 5) }.filter { !beside.contains($0) }
    return free.first { tone in !one.tones.values.contains(tone) } ?? free.first ?? 0
  }

  /// The layers a day is to have, coming from the ones it has: what is new grows in, what is gone closes up.
  private func recast(_ one: inout Standing, _ day: PlanDay, at once: Bool) {
    var runs = day.runs, before = one.day.runs
    // A row just saved has a new name for the same thing.
    let lost = before.indices.filter { index in !runs.contains { $0.key == before[index].key } }
    let found = runs.indices.filter { index in !before.contains { $0.key == runs[index].key } }
    if lost.count == found.count {
      for (old, new) in zip(lost, found) where before[old].count == runs[new].count {
        let (from, to) = (before[old].key, runs[new].key)
        one.tones[to] = one.tones.removeValue(forKey: from)
        for index in one.layers.indices where one.layers[index].key == from { one.layers[index].key = to }
        before[old] = runs[new]
      }
    }
    for index in runs.indices { one.tones[runs[index].key] = tone(runs, index, in: one) }
    runs.reverse()
    before.reverse()
    let kept = Set(Self.common(before.map(\.key), runs.map(\.key)))
    var next: [Layer] = [], from = 0
    let old = one.layers
    func add(_ key: String, _ count: Int) {
      for _ in 0..<max(0, count) {
        one.casts += 1
        next.append(Layer(key: key, tone: one.tones[key] ?? 0, cast: one.casts, thick: once ? Sprung(1) : Sprung(0, goal: 1), lit: chosen.isEmpty ? 0 : key == chosen ? 1 : -1))
      }
    }
    func close(until key: String?) {
      while from < old.count, key == nil || old[from].key != key || old[from].leaving {
        var layer = old[from]
        layer.thick.goal = 0
        next.append(layer)
        from += 1
      }
    }
    for run in runs {
      guard kept.contains(run.key) else { add(run.key, run.count); continue }
      close(until: run.key)
      var staying = 0
      while from < old.count, old[from].key == run.key {
        var layer = old[from]
        if !layer.leaving {
          staying += 1
          if staying > run.count { layer.thick.goal = 0 }
        }
        next.append(layer)
        from += 1
      }
      add(run.key, run.count - staying)
    }
    close(until: nil)
    one.layers = Array((once ? next.filter { !$0.leaving } : next).prefix(Self.most))
    one.day = day
  }

  /// The longest run of names both lists have in the same order.
  private static func common(_ a: [String], _ b: [String]) -> [String] {
    var longest = Array(repeating: Array(repeating: [String](), count: b.count + 1), count: a.count + 1)
    for i in a.indices.reversed() {
      for j in b.indices.reversed() {
        longest[i][j] = a[i] == b[j] ? [a[i]] + longest[i + 1][j + 1]
          : longest[i + 1][j].count >= longest[i][j + 1].count ? longest[i + 1][j] : longest[i][j + 1]
      }
    }
    return longest[0][0]
  }

  override func prepare() {
    guard changed, loaded != nil else { return }
    changed = false
    let days = (try? JSONDecoder().decode([PlanDay].self, from: Data(self.days.utf8))) ?? []
    var known = scene == shownScene ? Dictionary(standing.map { ($0.day.id, $0) }, uniquingKeysWith: { first, _ in first }) : [:]
    // A day just saved for the first time has a new name too.
    let lost = standing.filter { one in !one.leaving && known[one.day.id] != nil && !days.contains { $0.id == one.day.id } }
    let found = days.filter { known[$0.id] == nil }
    if lost.count == 1, found.count == 1, lost[0].day.slot == found[0].slot, lost[0].day.runs.map(\.count) == found[0].runs.map(\.count) {
      known[found[0].id] = known.removeValue(forKey: lost[0].day.id)
    }
    shownScene = scene
    var next = days.map { day -> Standing in
      var one = known.removeValue(forKey: day.id)
        ?? Standing(day: PlanDay(id: day.id, slot: day.slot, big: day.big, small: day.small, runs: []), tall: Sprung(day.big.y), slot: Double(day.slot), small: day.small)
      recast(&one, day, at: one.here == 0)
      one.tall.goal = day.big.y
      one.leaving = false
      return one
    }
    for var gone in known.values where gone.here > 0 {
      gone.leaving = true
      next.append(gone)
    }
    standing = next
    stirred = clock
  }

  /// Everything on its way to where it should be. Returns whether any of it still is.
  private func settle(_ dt: Double, still: Bool) -> Bool {
    var moving = false
    func follow(_ value: inout Double, _ goal: Double, _ pace: Double) {
      guard value != goal else { return }
      if still { value = goal; return }
      value += (goal - value) * (1 - exp(-dt * pace))
      if abs(goal - value) < 0.003 { value = goal } else { moving = true }
    }
    follow(&busy, chosen.isEmpty ? 0 : 1, 11)
    for index in standing.indices {
      follow(&standing[index].here, standing[index].leaving ? 0 : 1, 9)
      follow(&standing[index].slot, Double(standing[index].day.slot), 11)
      for axis in 0..<2 { follow(&standing[index].small[axis], standing[index].day.small[axis], 11) }
      if standing[index].tall.step(dt, still: still) { moving = true }
      for layer in standing[index].layers.indices {
        if standing[index].layers[layer].thick.step(dt, still: still) { moving = true }
        let mine = standing[index].layers[layer].key == chosen
        follow(&standing[index].layers[layer].lit, chosen.isEmpty ? 0 : mine ? 1 : -1, 12)
      }
      standing[index].layers.removeAll { $0.leaving && $0.thick.value < 0.012 }
    }
    standing.removeAll { $0.leaving && $0.here < 0.01 }
    return moving
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let pen = loaded else { return nil }
    let moving = settle(dt, still: still) || clock - stirred < 0.3
    let scale = Double(traitCollection.displayScale)
    let (slabs, tones, each) = arrange(width: size.width / scale, scale: scale)
    let page = SIMD4(Float(size.width), Float(size.height), light ? 1 : 0, 0)
    return (moving, { layer in
      pen.paint(layer, clear: true) { encoder in
        guard !slabs.isEmpty,
              let slab = pen.device.makeBuffer(bytes: slabs, length: slabs.count * MemoryLayout<Slab>.stride),
              let tone = pen.device.makeBuffer(bytes: tones, length: tones.count),
              let place = pen.device.makeBuffer(bytes: each, length: each.count * MemoryLayout<SIMD4<Float>>.stride) else { return }
        encoder.setVertexBytes([page], length: MemoryLayout<SIMD4<Float>>.stride, index: 0)
        encoder.setVertexBuffer(slab, offset: 0, index: 1)
        encoder.setFragmentBytes([page], length: MemoryLayout<SIMD4<Float>>.stride, index: 0)
        encoder.setFragmentBuffer(slab, offset: 0, index: 1)
        encoder.setFragmentBuffer(tone, offset: 0, index: 2)
        encoder.setFragmentBuffer(place, offset: 0, index: 3)
        encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: slabs.count)
      }
    })
  }

  // MARK: - Where everything is

  /// From one day in front to the next, as far as the finger that brings it (`REACH` in lib/historyMotion).
  private static let reach = 172.0
  private static let cool = SIMD3<Float>(0.52, 0.58, 0.68), bright = SIMD3<Float>(0.70, 0.76, 0.86), white = SIMD3<Float>(1, 1, 1)

  private func arrange(width: Double, scale: Double) -> ([Slab], [UInt8], [SIMD4<Float>]) {
    var slabs: [Slab] = [], tones: [UInt8] = [], each: [SIMD4<Float>] = [.zero]
    func glow(_ x: Double, _ y: Double, _ rx: Double, _ ry: Double, _ color: SIMD3<Float>, _ strength: Double) {
      guard strength > 0.004 else { return }
      slabs.append(Slab(rect: SIMD4(Float((x - rx) * scale), Float((y - ry) * scale), Float(rx * 2 * scale), Float(ry * 2 * scale)),
                        kind: SIMD4(1, 1, 0, 0), look: SIMD4(color, Float(strength)), more: .zero))
    }
    func put(_ one: Standing, _ r: SIMD4<Double>, large: Bool, solid: Double, depth: Double, shine: Double) {
      guard solid > 0.004, r.z > 0.5, r.w > 0.5, r.x < width, r.x + r.z > 0 else { return }
      let start = tones.count, places = each.count
      var count = 0
      if large {
        var under = 0.0
        for layer in one.layers {
          tones.append(layer.tone)
          each.append(SIMD4(Float(under), Float(layer.cast), Float(layer.lit), 0))
          under += max(0.004, layer.thick.value)
        }
        count = one.layers.count
        each.append(SIMD4(Float(under), 0, 0, 0))
      } else {
        for run in one.day.runs.reversed() { tones.append(one.tones[run.key] ?? 0) }
        count = one.day.runs.count
      }
      // Room past the last one, as the shader may look a layer ahead.
      tones += [0, 0]
      slabs.append(Slab(
        rect: SIMD4<Float>(r * scale),
        kind: SIMD4(0, Float(solid), Float(depth * scale), Float(shine)),
        look: SIMD4(Float(count), count > 0 ? 1 : 0, Float(clock + Double(abs(one.day.id.hashValue % 97))), 0),
        more: SIMD4(Float(start), Float(places), large && count > 0 ? 1 : 0, 0)))
    }

    // The row first: every day small, and the light on the one in front.
    let shown = 1 - min(1, busy * 1.5)
    if shown > 0 {
      if !standing.isEmpty { glow(first + gap * at - slide, row - 20, 44, 44, light ? Self.white : Self.bright, (light ? 0.9 : 0.42) * shown) }
      for one in standing {
        let near = max(0, 1 - abs(one.slot - at)), quiet = contrast ? 0.85 : light ? 0.72 : 0.62
        let grown = 0.72 + 0.28 * one.here, w = one.small.x * grown, h = one.small.y * grown
        put(one, SIMD4(first + gap * one.slot - slide - w / 2, row - h, w, h), large: false,
            solid: (quiet + (1 - quiet) * near) * one.here * shown, depth: 9, shine: 0.24)
      }
    }
    // Then the day in front and the ones coming and going beside it.
    for one in standing {
      let away = one.slot - at, near = max(0, 1 - abs(away) * 1.15) * one.here
      guard near > 0.004 else { continue }
      let w = one.day.big.x, h = max(8, one.tall.value), x = right - w + away * Self.reach
      glow(x + w / 2, floor - h / 2, 210, 260, light ? Self.white : Self.cool, (light ? 0.8 : 0.20) * near)
      if busy > 0, abs(away) < 0.5, let (middle, thick) = lit(one, h) {
        glow(x + w / 2, floor - middle, 130, max(60, thick * 0.7), Self.bright, (light ? 0 : 0.20) * near * busy)
      }
      put(one, SIMD4(x, floor - h, w, h), large: true, solid: near, depth: 52, shine: (light ? 0.22 : 0.32) * (1 - 0.6 * busy))
    }
    return (slabs, tones, each)
  }

  /// The middle of the chosen movement's layers up from the floor, and how thick they are together.
  private func lit(_ one: Standing, _ height: Double) -> (Double, Double)? {
    var under = 0.0, from: Double?, to = 0.0
    for layer in one.layers {
      if layer.key == chosen { from = from ?? under; to = under + layer.thick.value }
      under += layer.thick.value
    }
    guard let from, under > 0 else { return nil }
    return ((from + to) / 2 / under * height, (to - from) / under * height)
  }
}
