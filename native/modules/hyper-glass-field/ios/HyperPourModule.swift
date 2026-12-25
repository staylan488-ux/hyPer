import ExpoModulesCore
import Metal
import UIKit

public class HyperPourModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperPour")
    // Its shader is ready before the first set is logged.
    OnCreate { PourRenderer.worker.async { _ = PourRenderer.shared } }
    View(HyperPourView.self) {
      Prop("tones") { (v: HyperPourView, value: [Int]) in v.tones = value.prefix(Self.layers).map { UInt8(clamping: $0) & 127 } }
      Prop("ahead") { (v: HyperPourView, value: [Int]) in v.ahead = value.map { UInt8(clamping: $0) & 127 } }
      Prop("lit") { (v: HyperPourView, value: [Int]) in v.lit = value }
      Prop("total") { (v: HyperPourView, value: Int) in v.total = Double(min(Self.layers, max(1, value))) }
      Prop("from") { (v: HyperPourView, value: Int) in v.from = Double(max(0, value)) }
      Prop("endsAt") { (v: HyperPourView, value: Double?) in v.cooling.endsAt = value }
      Prop("held") { (v: HyperPourView, value: Double) in v.cooling.held = value }
      Prop("duration") { (v: HyperPourView, value: Double) in v.cooling.duration = value }
      Prop("finished") { (v: HyperPourView, value: Bool) in v.finished = value }
      Prop("active") { (v: HyperPourView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperPourView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperPourView, value: Bool) in v.contrast = value }
      OnViewDidUpdateProps { (view: HyperPourView) in view.update() }
    }
  }

  /// As many layers as the shader keeps a tone for.
  static let layers = 128
}

private final class PourRenderer {
  static let shared = PourRenderer()
  static let worker = DispatchQueue(label: "hyPer.pour", qos: .userInitiated)
  let device: MTLDevice
  let queue: MTLCommandQueue
  let pipeline: MTLRenderPipelineState

  private init?() {
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
    self.device = device
    self.queue = queue
    do {
      let library = try device.makeLibrary(source: pourSource, options: nil)
      let descriptor = MTLRenderPipelineDescriptor()
      descriptor.vertexFunction = library.makeFunction(name: "pourVertex")
      descriptor.fragmentFunction = library.makeFunction(name: "pourFragment")
      descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
      pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    } catch {
      NSLog("hyPer Pour could not prepare its glass: %@", error.localizedDescription)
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
    NSLog("[pour] %.0f fps, gpu %.2f ms", Double(frames) / (now - since), gpu / Double(frames))
    (frames, gpu, since) = (0, 0, now)
  }

  func draw(_ layer: CAMetalLayer, uniforms: [Float], tones: [UInt8]) {
    guard let output = layer.nextDrawable(), let command = queue.makeCommandBuffer() else { return }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = output.texture
    pass.colorAttachments[0].loadAction = .dontCare
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
    encoder.setRenderPipelineState(pipeline)
    encoder.setFragmentBytes(uniforms, length: uniforms.count * MemoryLayout<Float>.stride, index: 0)
    encoder.setFragmentBytes(tones, length: tones.count, index: 1)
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

/// The workout as a block of glass: a layer for each logged set, the last one
/// cooling with the rest after it.
final class HyperPourView: ExpoView, RestingGlass {
  var tones: [UInt8] = [], total = 1.0, from = 0.0
  /// The layers that broke a record. They keep some of their fire once the block is finished.
  var lit: [Int] = []
  /// The sets still to do, etched into the empty glass.
  var ahead: [UInt8] = []
  var cooling = Cooling()
  /// Nothing left to log: light moves through the block, so it never looks switched off.
  var finished = false
  var active = false, light = false, contrast = false

  private let surface = GlassMetalView()
  private var renderer: PourRenderer?
  private var link: CADisplayLink?
  private var foreground = UIApplication.shared.applicationState == .active
  private var pouring: Pouring?
  /// The layers on screen, or nil before the first frame.
  private var shown: Double?
  private var molten = 0.0
  private var shownTotal: Double?, shownHeat: Double?
  private var clock = 1.7, previous = 0.0, livelyUntil = 0.0
  private var rate: Float = 0
  /// When a rest was paused. The melt settles after a while, rather than run for nobody.
  private var pausedAt: Double?
  /// The app keeps the screen on during a workout, so the light comes to rest too if the page is left up.
  private static let driftFor = 180.0
  private var drift = 0.0, driftFrom: Double?
  private var kept = 0.0
  private var drawing = false
  private var hiddenSince: Double?
  private var sleeping = false
  private var reduced: Bool { UIAccessibility.isReduceMotionEnabled }
  private var hasDrawableSize: Bool {
    let size = surface.metalLayer.drawableSize
    return size.width > 0 && size.height > 0
  }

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
    GlassRest.add(self)
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(suspend), name: UIApplication.willResignActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(update), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    center.addObserver(self, selector: #selector(powerChanged), name: .NSProcessInfoPowerStateDidChange, object: nil)
    PourRenderer.worker.async { [weak self] in
      guard let renderer = PourRenderer.shared else { return }
      DispatchQueue.main.async { [weak self] in
        self?.renderer = renderer
        self?.surface.metalLayer.device = renderer.device
        self?.update()
      }
    }
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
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
    if let window { GlassRest.attach(to: window) }
    update()
  }

  @objc private func suspend() { foreground = false; update() }
  @objc private func resume() { foreground = true; update() }
  @objc private func powerChanged() { DispatchQueue.main.async { [weak self] in self?.update() } }

  private func stop() {
    link?.invalidate()
    link = nil
    previous = 0
    rate = 0
  }

  /// Asleep only while scrolled out of sight, and it takes a touch to scroll back.
  func touched() {
    hiddenSince = nil
    if sleeping { update() }
  }

  @objc func update() {
    hiddenSince = nil
    sleeping = false
    guard active, foreground, window != nil, renderer != nil, !bounds.isEmpty, hasDrawableSize else {
      driftFrom = nil
      stop()
      return
    }
    let now = CACurrentMediaTime(), count = Double(tones.count)
    // A new layer pours in; anything else (a set taken back, a screen come back to) is simply there.
    // `from` may be ahead of what this view last drew: another page has shown those layers since.
    let known = shown == nil ? min(from, count) : max(pouring?.to ?? shown ?? count, min(from, count))
    if count > known, !reduced {
      // A set logged while one still pours joins the same pour.
      pouring = Pouring(start: now + (shown == nil ? 0.26 : 0.04), from: pouring.map { $0.sample(now).level } ?? known, to: count)
      molten = known
      livelyUntil = now + 15
    } else if count != known || shown == nil {
      pouring = nil
      molten = max(0, count - 1)
    }
    if pouring == nil { shown = count } else if shown == nil { shown = known }
    pausedAt = cooling.duration > 0 && cooling.endsAt == nil ? pausedAt ?? now : nil
    if link == nil {
      let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
      display.add(to: .main, forMode: .common)
      link = display
    }
    render(now)
  }

  /// The pour runs at the display's own rate. As the glass thickens it moves less and needs fewer frames.
  private func pace(_ now: Double, _ heat: Double, _ easing: Bool = false) {
    let glint = cooling.glint(Date().timeIntervalSince1970)
    let next: Float = reduced ? 10
      : ProcessInfo.processInfo.isLowPowerModeEnabled ? 30
      : pouring != nil ? 120
      : easing || now < livelyUntil || (glint > 0 && glint < 1) ? 60 : heat > 0.35 || finished ? 30 : 20
    guard next != rate else { return }
    rate = next
    link?.preferredFrameRateRange = CAFrameRateRange(minimum: min(10, next), maximum: next, preferred: next)
  }

  private func paceOffscreen() {
    guard rate != 10 else { return }
    rate = 10
    link?.preferredFrameRateRange = CAFrameRateRange(minimum: 10, maximum: 10, preferred: 10)
  }

  @objc private func tick(_ display: CADisplayLink) {
    guard let window, convert(bounds, to: window).intersects(window.bounds.inset(by: UIEdgeInsets(top: window.safeAreaInsets.top, left: 0, bottom: 0, right: 0))) else {
      previous = 0
      paceOffscreen()
      let since = hiddenSince ?? display.targetTimestamp
      hiddenSince = since
      if display.targetTimestamp - since >= GlassRest.after {
        sleeping = true
        stop()
      }
      return
    }
    hiddenSince = nil
    render(display.targetTimestamp)
  }

  private func render(_ now: Double) {
    let metal = surface.metalLayer
    guard let renderer, !drawing, metal.drawableSize.width > 0, metal.drawableSize.height > 0 else { return }
    // After resting, step with a normal frame interval instead of 0 so skipped movements ease smoothly.
    let dt = previous > 0 ? min(0.1, max(0, now - previous)) : (shownTotal != nil ? 1.0 / 60.0 : 0)
    previous = now
    var frame = Pouring.Frame(level: shown ?? 0)
    if let pouring {
      frame = pouring.sample(now)
      if now >= pouring.end {
        self.pouring = nil
        shown = pouring.to
        frame = .init(level: pouring.to)
      }
    }
    // Time added to a rest warms the layer again, and a skipped movement makes the block shorter. Neither jumps.
    func follow(_ value: Double?, _ target: Double, _ pace: Double) -> Double {
      guard let value, !reduced else { return target }
      guard dt > 0 else { return value }
      return value + (target - value) * (1 - exp(-dt * pace))
    }
    let wall = Date().timeIntervalSince1970
    let targetHeat = cooling.heat(wall), targetTotal = max(total, Double(tones.count))
    let heat = follow(shownHeat, targetHeat, 3.4), whole = follow(shownTotal, targetTotal, 6)
    shownHeat = heat
    shownTotal = whole
    let settled = pausedAt.map { min(1, max(0, (now - $0 - 12) / 3)) } ?? 0
    clock += reduced ? 0 : dt * (pouring != nil ? 1 : (0.10 + 0.75 * heat) * (1 - settled))
    driftFrom = finished && !reduced ? driftFrom ?? now : nil
    let ebb = driftFrom.map { min(1, max(0, (now - $0 - Self.driftFor) / 5)) } ?? 1
    drift += dt * (1 - ebb) * (1 - heat)
    // The last layer sets first, then the records light up.
    if lit.isEmpty { kept = 0 } else if reduced { kept = 1 } else if heat < 0.3 { kept = min(1, kept + dt / 1.6) }
    // Between sets, glass that has set is still. It draws again when a set or the rest changes.
    let cold = targetHeat == 0 && heat < 0.004 && (cooling.endsAt == nil || cooling.left(wall) == 0)
    let easing = abs(whole - targetTotal) >= 0.004 || abs(heat - targetHeat) >= 0.004
    if pouring == nil, abs(whole - max(total, Double(tones.count))) < 0.004, (cold && ebb == 1) || settled == 1 { stop() } else { pace(now, heat, easing) }
    let size = metal.drawableSize
    let values = [size.width, size.height, clock, frame.level, max(whole, frame.level), molten, heat * frame.lit, frame.slosh,
                  frame.threadTop, frame.threadFoot, light ? 1 : 0, reduced ? 0 : cooling.glint(wall), drift, kept * kept * (3 - 2 * kept), ahead.isEmpty ? 0 : 1, contrast ? 1 : 0].map { Float($0) }
    let coming = ahead.prefix(HyperPourModule.layers - tones.count)
    var colors = tones + coming + [UInt8](repeating: 0, count: HyperPourModule.layers - tones.count - coming.count)
    for layer in lit where tones.indices.contains(layer) { colors[layer] |= 128 }
    drawing = true
    PourRenderer.worker.async { [weak self, colors] in
      renderer.draw(metal, uniforms: values, tones: colors)
      DispatchQueue.main.async { [weak self] in self?.drawing = false }
    }
  }
}
