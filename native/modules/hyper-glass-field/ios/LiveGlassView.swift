import ExpoModulesCore
import Metal
import UIKit

/// One piece of glass: its shader, compiled once, and the drawing of a frame of it.
final class GlassPen {
  /// Every frame is drawn here, off the main thread.
  static let worker = DispatchQueue(label: "hyPer.liveGlass", qos: .userInitiated)
  let device: MTLDevice
  private let name: String
  private let queue: MTLCommandQueue
  private let pipeline: MTLRenderPipelineState

  /// `over`: it draws many things over each other on a clear page, rather than one that fills it.
  init?(_ name: String, source: String, vertex: String, fragment: String, over: Bool = false) {
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
    (self.name, self.device, self.queue) = (name, device, queue)
    do {
      let library = try device.makeLibrary(source: source, options: nil)
      let descriptor = MTLRenderPipelineDescriptor()
      descriptor.vertexFunction = library.makeFunction(name: vertex)
      descriptor.fragmentFunction = library.makeFunction(name: fragment)
      let color = descriptor.colorAttachments[0]!
      color.pixelFormat = .bgra8Unorm
      if over {
        color.isBlendingEnabled = true
        color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
      }
      pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    } catch {
      NSLog("hyPer %@ could not prepare its glass: %@", name, error.localizedDescription)
      return nil
    }
  }

  // `-hyperGlassStats YES` logs its frame rate and GPU time, as the glass behind the app does.
  private let stats = UserDefaults.standard.bool(forKey: "hyperGlassStats")
  private var frames = 0, gpu = 0.0, since = CACurrentMediaTime()

  private func count(_ ms: Double) {
    frames += 1
    gpu += ms
    let now = CACurrentMediaTime()
    guard now - since >= 2 else { return }
    NSLog("[%@] %.0f fps, gpu %.2f ms", name, Double(frames) / (now - since), gpu / Double(frames))
    (frames, gpu, since) = (0, 0, now)
  }

  func draw(_ layer: CAMetalLayer, uniforms: [Float], each: [SIMD4<Float>], textures: [MTLTexture] = []) {
    paint(layer) { encoder in
      encoder.setFragmentBytes(uniforms, length: uniforms.count * MemoryLayout<Float>.stride, index: 0)
      encoder.setFragmentBytes(each, length: each.count * MemoryLayout<SIMD4<Float>>.stride, index: 1)
      if !textures.isEmpty { encoder.setFragmentTextures(textures, range: 0..<textures.count) }
      encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    }
  }

  func paint(_ layer: CAMetalLayer, clear: Bool = false, _ encode: (MTLRenderCommandEncoder) -> Void) {
    guard let output = layer.nextDrawable(), let command = queue.makeCommandBuffer() else { return }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = output.texture
    pass.colorAttachments[0].loadAction = clear ? .clear : .dontCare
    pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0)
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
    encoder.setRenderPipelineState(pipeline)
    encode(encoder)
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

/// Glass on a page that answers at the display's full rate and then wanders slowly, as Tide does at
/// rest. It holds still with Reduce Motion, and stops off screen, behind another page or in the background.
class LiveGlassView: ExpoView {
  var active = false, light = false, contrast = false
  /// Seconds it has been moving.
  private(set) var clock = 14.0

  private let surface = GlassMetalView()
  private var link: CADisplayLink?
  private var foreground = UIApplication.shared.applicationState == .active
  private var previous = 0.0
  private var rate: Float = 0
  private var drawing = false
  private var reduced: Bool { UIAccessibility.isReduceMotionEnabled }

  /// Frames a second while it only wanders.
  var resting: Float { 60 }
  /// What draws it, once `load` has found it.
  var pen: GlassPen? { nil }
  /// Off the main thread, once: returns what keeps the result, to run on it.
  func load() -> (() -> Void)? { nil }
  /// Before drawing, when something about it changed.
  func prepare() {}
  /// The next frame `dt` seconds on, or at once where it is going when `still`: whether it is on its way
  /// somewhere, and how to draw it. In the size given, in pixels.
  func frame(_ dt: Double, still: Bool, size: CGSize) -> (moving: Bool, draw: (CAMetalLayer) -> Void)? { nil }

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
    GlassPen.worker.async { [weak self] in
      guard let keep = self?.load() else { return }
      DispatchQueue.main.async { [weak self] in
        keep()
        self?.surface.metalLayer.device = self?.pen?.device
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
    guard active, foreground, window != nil, pen != nil, !bounds.isEmpty else {
      stop()
      return
    }
    prepare()
    if reduced {
      stop()
      render(CACurrentMediaTime())
      return
    }
    if link == nil {
      let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
      display.add(to: .main, forMode: .common)
      link = display
      rate = 0
    }
    pace(120)
  }

  private func pace(_ wanted: Float) {
    let next: Float = ProcessInfo.processInfo.isLowPowerModeEnabled ? 30 : wanted
    guard let link, next != rate else { return }
    rate = next
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: next, preferred: next)
  }

  @objc private func tick(_ display: CADisplayLink) {
    // Behind the status bar is out of sight, and what is out of sight asks nothing of the display.
    guard let window, convert(bounds, to: window).intersects(window.bounds.inset(by: UIEdgeInsets(top: window.safeAreaInsets.top, left: 0, bottom: 0, right: 0))) else {
      previous = 0
      pace(30)
      return
    }
    render(display.targetTimestamp)
  }

  private func render(_ now: Double) {
    guard !drawing || reduced else { return }
    let dt = previous > 0 ? min(0.083, max(0, now - previous)) : 0
    let metal = surface.metalLayer
    clock += dt
    guard let next = frame(dt, still: reduced, size: metal.drawableSize) else { return }
    previous = now
    pace(next.moving ? 120 : resting)
    drawing = true
    GlassPen.worker.async { [weak self] in
      next.draw(metal)
      DispatchQueue.main.async { [weak self] in self?.drawing = false }
    }
  }
}
