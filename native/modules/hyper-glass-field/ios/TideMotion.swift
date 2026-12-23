import Foundation

/// How high liquid stands in a unit disk (from -1 at the foot to 1 at the crown) when it covers
/// `share` (0…1) of the disk's area. Linear height would make a quarter look like ~19%.
func orbFillHeight(_ share: Double) -> Double {
  if share <= 0 { return -1 }
  if share >= 1 { return 1 }
  var low = -1.0, high = 1.0
  for _ in 0..<20 {
    let h = (low + high) / 2
    if (h * (1 - h * h).squareRoot() + asin(h)) / .pi + 0.5 < share { low = h } else { high = h }
  }
  return (low + high) / 2
}

/// A unit disk fills by area. Linear height would make a quarter of the day's
/// calories look like a much smaller meal than it was.
struct TideFrame {
  let progress: Double
  var surge = 0.0
  var rock = 0.0
  var seal = 0.0
  var pulse = 1.0
  var age = 5.0

  static func resting(_ amount: Double) -> Self {
    Self(progress: amount, seal: amount >= 1 ? 1 : 0)
  }

  var height: Double {
    if progress <= 0 { return -1.02 }
    if progress >= 1 { return 1.02 }
    return orbFillHeight(progress)
  }
}

struct TideRise {
  let start: Double
  let from: TideFrame
  let to: Double

  var duration: Double { 0.63 + abs(to - from.progress) * 0.53 + 0.07 * (1 - to) }
  var end: Double { start + (to >= 1 ? 3.72 : 1.97) }

  func sample(_ now: Double) -> TideFrame {
    func smooth(_ value: Double) -> Double {
      let x = max(0, min(1, value))
      return x*x*(3 - 2*x)
    }
    let u = max(0, now - start)
    let phase = min(1, u / duration)
    let blend = 1 - pow(1 - phase, 3) * (1 + 2.95 * phase)
    let delta = to - from.progress
    let strength = min(1, sqrt(abs(delta) * 3.5))
    let rock = sin((7 + to * 1.9) * u - 1.25) * exp(-2.35 * u)
    let arrived = to >= 1 && from.seal < 1
    let mark = arrived ? smooth((u - duration + 0.038) / 0.58) : 0
    return TideFrame(
      progress: phase >= 1 ? to : from.progress + delta * blend,
      surge: sin(phase * .pi) * strength * (0.84 + 0.16 * to),
      rock: rock * strength * smooth(u / 0.22) * (delta >= 0 ? 1 : -1),
      seal: to < 1 ? from.seal * (1 - smooth(u / 0.205)) : from.seal + (1 - from.seal) * mark,
      pulse: arrived ? smooth((u - duration + 0.10) / 0.90) : 1,
      age: arrived ? max(0, u - duration) : 5
    )
  }
}
