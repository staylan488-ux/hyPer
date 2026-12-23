import Foundation

private func ease(_ value: Double) -> Double {
  let x = max(0, min(1, value))
  return x * x * (3 - 2 * x)
}

/// One pour: the thread falls, the new layers rise under it, its tail follows
/// and the surface rocks to rest. Times are seconds from the start.
struct Pouring {
  let start: Double
  let from: Double
  let to: Double

  static let fall = 0.20
  var rise: Double { 0.62 + 0.10 * min(4, to - from - 1) }
  var landed: Double { start + Self.fall }
  var end: Double { start + Self.fall + rise + 2.4 }

  struct Frame {
    var level = 0.0, threadTop = 0.0, threadFoot = 0.0, slosh = 0.0
    /// How much of the molten layer is there to glow yet.
    var lit = 1.0
  }

  func sample(_ now: Double) -> Frame {
    let t = now - start
    if t <= 0 { return Frame(level: from, lit: 0) }
    let up = ease((t - Self.fall) / rise)
    let level = from + (to - from) * up
    let tail = max(0, t - Self.fall - rise * 0.80) / 0.34
    let since = max(0, t - Self.fall)
    return Frame(
      level: level,
      threadTop: tail >= 1 ? 0 : 1 - tail * tail,
      threadFoot: tail >= 1 ? 0 : max(0, 1 - pow(t / Self.fall, 2)),
      slosh: 0.62 * sin(6.4 * since) * exp(-1.75 * since) * ease(since / 0.16),
      lit: ease((level - from) / 0.45)
    )
  }
}

/// How hot the last layer is, from the rest that is left: molten as it starts, set as it ends.
struct Cooling {
  /// When the rest runs out, in seconds since 1970, or nil while it is paused.
  var endsAt: Double?
  /// Seconds left while paused.
  var held = 0.0
  var duration = 0.0

  func left(_ now: Double) -> Double { max(0, endsAt.map { $0 - now } ?? held) }

  func heat(_ now: Double) -> Double {
    guard duration > 0 else { return 0 }
    // Set just before the rest is over, so the glint that says so has time to cross it.
    return min(1, max(0, (left(now) - 1.6) / max(1, duration - 1.6)))
  }

  /// The glint's way across, over the last moment of the rest.
  func glint(_ now: Double) -> Double {
    guard duration > 0, endsAt != nil else { return 0 }
    let rest = left(now)
    return rest > 1.3 ? 0 : 1 - max(0, rest - 0.2) / 1.1
  }
}
