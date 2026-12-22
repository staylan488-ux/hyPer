import ExpoModulesCore
import Metal
import UIKit

public class HyperBodyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperBody")
    View(HyperBodyView.self) {
      Prop("shares") { (v: HyperBodyView, value: [Double]) in v.shares = Self.each(value) }
      Prop("warmth") { (v: HyperBodyView, value: [Double]) in v.warmth = Self.each(value) }
      Prop("chosen") { (v: HyperBodyView, value: Int) in v.chosen = value }
      Prop("active") { (v: HyperBodyView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperBodyView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperBodyView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperBodyView) in view.update() }
    }
  }

  /// One value from 0 to 1 for each muscle, however many came.
  private static func each(_ values: [Double]) -> [Double] {
    (0..<BodyFigure.muscles).map { $0 < values.count && values[$0].isFinite ? min(1, max(0, values[$0])) : 0 }
  }
}

/// The figure and its shader, read once.
private final class BodyGlass {
  static let shared = BodyGlass()
  let pen: GlassPen
  let figure: BodyFigure
  let textures: [MTLTexture]

  private init?() {
    guard let pen = GlassPen("body", source: bodySource, vertex: "bodyVertex", fragment: "bodyFragment") else { return nil }
    let home = Bundle(for: HyperBodyView.self)
    let bundle = home.url(forResource: "HyperGlassFieldResources", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? home
    guard let url = bundle.url(forResource: "body", withExtension: "bin"), let data = try? Data(contentsOf: url),
          let figure = BodyFigure(data), let textures = figure.textures(pen.device) else {
      NSLog("hyPer Body could not read its figure")
      return nil
    }
    (self.pen, self.figure, self.textures) = (pen, figure, textures)
  }

  /// The warmth around the muscles that hold some.
  func glow(_ heat: [Float]) -> MTLTexture? {
    let glow = figure.glow(heat)
    let descriptor = MTLTextureDescriptor()
    descriptor.textureType = .type2DArray
    descriptor.pixelFormat = .r16Float
    descriptor.width = glow.width
    descriptor.height = glow.height
    descriptor.arrayLength = 2
    guard let texture = pen.device.makeTexture(descriptor: descriptor) else { return nil }
    for (slice, values) in glow.values.enumerated() {
      let halves = values.map { Float16($0) }
      halves.withUnsafeBytes {
        texture.replace(region: MTLRegionMake2D(0, 0, glow.width, glow.height), mipmapLevel: 0, slice: slice,
                        withBytes: $0.baseAddress!, bytesPerRow: glow.width * 2, bytesPerImage: $0.count)
      }
    }
    return texture
  }
}

/// The week's training as a glass figure, front and back.
final class HyperBodyView: LiveGlassView {
  /// How much of each muscle's plan is done, and how warm it still is.
  var shares = [Double](repeating: 0, count: BodyFigure.muscles)
  var warmth = [Double](repeating: 0, count: BodyFigure.muscles)
  /// The muscle the page is talking about, or -1.
  var chosen = -1

  private var glass: BodyGlass?
  /// What is on screen on its way to what the page says: share, heat and quiet for each muscle.
  private var shown: [SIMD3<Double>]?
  private var glow: MTLTexture?, glowFor: [Double]?, glowUp = 0.0

  override var pen: GlassPen? { glass?.pen }
  override func load() -> (() -> Void)? {
    guard let glass = BodyGlass.shared else { return nil }
    return { [weak self] in self?.glass = glass }
  }

  override func prepare() {
    let heat = zip(shares, warmth).map { $1 * (0.4 + 0.6 * $0) }
    guard glowFor != heat else { return }
    glow = glass?.glow(heat.map { Float($0) })
    glowFor = heat
    glowUp = 0
  }

  override func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? {
    guard let glass, let glow else { return nil }
    let quietly = 0..<BodyFigure.muscles ~= chosen
    let goal = (0..<BodyFigure.muscles).map { SIMD3(shares[$0], warmth[$0], quietly && $0 != chosen ? 1 : 0) }
    // The glass is there at once; what is warm comes up in it.
    var next = still ? goal : shown ?? goal.map { SIMD3($0.x, 0, $0.z) }
    var moving = false
    let ease = SIMD3(1 - exp(-dt * 3.2), 1 - exp(-dt * 2.6), 1 - exp(-dt * 11))
    for index in next.indices where next[index] != goal[index] {
      next[index] += (goal[index] - next[index]) * ease
      let left = goal[index] - next[index]
      if max(abs(left.x), abs(left.y), abs(left.z)) > 0.004 { moving = true } else { next[index] = goal[index] }
    }
    shown = next
    glowUp = still ? 1 : glowUp + (1 - glowUp) * (1 - exp(-dt * 2.6))
    let figure = glass.figure
    let half = Double(Float(figure.width) / figure.density), tall = Double(Float(figure.height) / figure.density)
    let scale = min(size.width / (4 * half + Double(figure.gap)), size.height / tall)
    let uniforms = [size.width, size.height, scale, Double(figure.gap), clock, light ? 1 : 0, contrast ? 1 : 0,
                    quietly ? glowUp * 0.35 : glowUp, half, tall, Double(figure.top)].map { Float($0) }
    let muscles = next.map { SIMD4(Float($0.x), Float($0.y), Float($0.z), 0) }
    return (moving, { glass.pen.draw($0, uniforms: uniforms, each: muscles, textures: glass.textures + [glow]) })
  }
}
