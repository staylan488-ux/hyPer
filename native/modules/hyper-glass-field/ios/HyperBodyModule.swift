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

private final class BodyRenderer {
  static let shared = BodyRenderer()
  static let worker = DispatchQueue(label: "hyPer.body", qos: .userInitiated)
  let device: MTLDevice
  let figure: BodyFigure
  private let queue: MTLCommandQueue
  private let pipeline: MTLRenderPipelineState
  private let textures: [MTLTexture]

  private init?() {
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
    let home = Bundle(for: HyperBodyView.self)
    let bundle = home.url(forResource: "HyperGlassFieldResources", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? home
    guard let url = bundle.url(forResource: "body", withExtension: "bin"), let data = try? Data(contentsOf: url),
          let figure = BodyFigure(data), let textures = figure.textures(device) else {
      NSLog("hyPer Body could not read its figure")
      return nil
    }
    (self.device, self.queue, self.figure, self.textures) = (device, queue, figure, textures)
    do {
      let library = try device.makeLibrary(source: bodySource, options: nil)
      let descriptor = MTLRenderPipelineDescriptor()
      descriptor.vertexFunction = library.makeFunction(name: "bodyVertex")
      descriptor.fragmentFunction = library.makeFunction(name: "bodyFragment")
      descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
      pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    } catch {
      NSLog("hyPer Body could not prepare its glass: %@", error.localizedDescription)
      return nil
    }
  }

  func glow(_ heat: [Float]) -> MTLTexture? {
    let glow = figure.glow(heat)
    let descriptor = MTLTextureDescriptor()
    descriptor.textureType = .type2DArray
    descriptor.pixelFormat = .r16Float
    descriptor.width = glow.width
    descriptor.height = glow.height
    descriptor.arrayLength = 2
    guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
    for (slice, values) in glow.values.enumerated() {
      let halves = values.map { Float16($0) }
      halves.withUnsafeBytes {
        texture.replace(region: MTLRegionMake2D(0, 0, glow.width, glow.height), mipmapLevel: 0, slice: slice,
                        withBytes: $0.baseAddress!, bytesPerRow: glow.width * 2, bytesPerImage: $0.count)
      }
    }
    return texture
  }

  // `-hyperGlassStats YES` logs its frame rate and GPU time, as the glass behind the app does.
  private let stats = UserDefaults.standard.bool(forKey: "hyperGlassStats")
  private var frames = 0, gpu = 0.0, since = CACurrentMediaTime()

  private func count(_ ms: Double) {
    frames += 1
    gpu += ms
    let now = CACurrentMediaTime()
    guard now - since >= 2 else { return }
    NSLog("[body] %.0f fps, gpu %.2f ms", Double(frames) / (now - since), gpu / Double(frames))
    (frames, gpu, since) = (0, 0, now)
  }

  func draw(_ layer: CAMetalLayer, uniforms: [Float], muscles: [SIMD4<Float>], glow: MTLTexture) {
    guard let output = layer.nextDrawable(), let command = queue.makeCommandBuffer() else { return }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = output.texture
    pass.colorAttachments[0].loadAction = .dontCare
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
    encoder.setRenderPipelineState(pipeline)
    encoder.setFragmentBytes(uniforms, length: uniforms.count * MemoryLayout<Float>.stride, index: 0)
    encoder.setFragmentBytes(muscles, length: muscles.count * MemoryLayout<SIMD4<Float>>.stride, index: 1)
    encoder.setFragmentTextures(textures + [glow], range: 0..<textures.count + 1)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()
    if stats {
      command.addCompletedHandler { [weak self] done in
        let ms = (done.gpuEndTime - done.gpuStartTime) * 1000
        Self.worker.async { self?.count(ms) }
      }
    }
    command.present(output)
    command.commit()
  }
}

/// The week's training as a glass figure, front and back.
final class HyperBodyView: ExpoView {
  /// How much of each muscle's plan is done, and how warm it still is.
  var shares = [Double](repeating: 0, count: BodyFigure.muscles)
  var warmth = [Double](repeating: 0, count: BodyFigure.muscles)
  /// The muscle the page is talking about, or -1.
  var chosen = -1
  var active = false, light = false, contrast = false

  private let surface = GlassMetalView()
  private var renderer: BodyRenderer?
  private var link: CADisplayLink?
  private var foreground = UIApplication.shared.applicationState == .active
  private var clock = 14.0, previous = 0.0
  /// What is on screen on its way to what the page says: share, heat and quiet for each muscle.
  private var shown: [SIMD3<Double>]?
  private var glow: MTLTexture?, glowFor: [Double]?, glowUp = 0.0
  private var drawing = false
  private var reduced: Bool { UIAccessibility.isReduceMotionEnabled }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    addSubview(surface)
    let metal = surface.metalLayer
    surface.isOpaque = false
    metal.isOpaque = false
    metal.pixelFormat = .bgra8Unorm
    metal.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(suspend), name: UIApplication.willResignActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(update), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    center.addObserver(self, selector: #selector(powerChanged), name: .NSProcessInfoPowerStateDidChange, object: nil)
    BodyRenderer.worker.async { [weak self] in
      guard let renderer = BodyRenderer.shared else { return }
      DispatchQueue.main.async { [weak self] in
        self?.renderer = renderer
        self?.surface.metalLayer.device = renderer.device
        self?.update()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    surface.frame = bounds
    let scale = traitCollection.displayScale
    let size = CGSize(width: (bounds.width * scale).rounded(), height: (bounds.height * scale).rounded())
    if size.width > 0, size.height > 0 { surface.metalLayer.drawableSize = size }
    update()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    update()
  }

  @objc private func suspend() { foreground = false; update() }
  @objc private func resume() { foreground = true; update() }
  @objc private func powerChanged() { DispatchQueue.main.async { [weak self] in self?.update() } }

  private func stop() {
    link?.invalidate()
    link = nil
    previous = 0
  }

  @objc func update() {
    guard active, foreground, window != nil, let renderer, !bounds.isEmpty else {
      stop()
      return
    }
    if glowFor != warmth {
      glow = renderer.glow(zip(shares, warmth).map { Float($1 * (0.4 + 0.6 * $0)) })
      glowFor = warmth
      glowUp = 0
    }
    if reduced {
      stop()
      shown = nil
      render(CACurrentMediaTime())
      return
    }
    if link == nil {
      let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
      display.add(to: .main, forMode: .common)
      link = display
    }
    // It wanders slowly, as Tide does at rest, and answers a touch at the display's own rate.
    pace(ProcessInfo.processInfo.isLowPowerModeEnabled ? 30 : 120)
  }

  private var rate: Float = 0
  private func pace(_ next: Float) {
    guard let link, next != rate || link.preferredFrameRateRange.preferred != next else { return }
    rate = next
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: next, preferred: next)
  }

  @objc private func tick(_ display: CADisplayLink) {
    guard let window, convert(bounds, to: window).intersects(window.bounds) else {
      previous = 0
      return
    }
    render(display.targetTimestamp)
  }

  private func render(_ now: Double) {
    guard let renderer, let glow, !drawing || reduced else { return }
    let dt = previous > 0 ? min(0.083, max(0, now - previous)) : 0
    previous = now
    clock += dt
    let quietly = 0..<BodyFigure.muscles ~= chosen
    let goal = (0..<BodyFigure.muscles).map { SIMD3(shares[$0], warmth[$0], quietly && $0 != chosen ? 1 : 0) }
    // The glass is there at once; what is warm comes up in it.
    var next = shown ?? (reduced ? goal : goal.map { SIMD3($0.x, 0, $0.z) })
    var moving = false
    if !reduced {
      let ease = SIMD3(1 - exp(-dt * 3.2), 1 - exp(-dt * 2.6), 1 - exp(-dt * 11))
      for index in next.indices {
        next[index] += (goal[index] - next[index]) * ease
        let left = goal[index] - next[index]
        if max(abs(left.x), abs(left.y), abs(left.z)) > 0.004 { moving = true } else { next[index] = goal[index] }
      }
    }
    shown = next
    glowUp = reduced ? 1 : glowUp + (1 - glowUp) * (1 - exp(-dt * 2.6))
    if !moving, link != nil, !ProcessInfo.processInfo.isLowPowerModeEnabled { pace(60) }
    let metal = surface.metalLayer, size = metal.drawableSize, figure = renderer.figure
    let half = Double(Float(figure.width) / figure.density), tall = Double(Float(figure.height) / figure.density)
    let scale = min(size.width / (4 * half + Double(figure.gap)), size.height / tall)
    let uniforms = [size.width, size.height, scale, Double(figure.gap), clock, light ? 1 : 0, contrast ? 1 : 0,
                    quietly ? glowUp * 0.35 : glowUp, half, tall, Double(figure.top)].map { Float($0) }
    let muscles = next.map { SIMD4(Float($0.x), Float($0.y), Float($0.z), 0) }
    drawing = true
    BodyRenderer.worker.async { [weak self] in
      renderer.draw(metal, uniforms: uniforms, muscles: muscles, glow: glow)
      DispatchQueue.main.async { [weak self] in self?.drawing = false }
    }
  }
}
