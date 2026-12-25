import ExpoModulesCore
import Metal
import UIKit

public class HyperTideModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperTide")
    View(HyperTideView.self) {
      Prop("progress") { (v: HyperTideView, p: Double) in v.amount = min(1, max(0, p)) }
      Prop("scope") { (v: HyperTideView, key: String) in v.scope = key }
      Prop("revision") { (v: HyperTideView, value: Int) in v.revision = value }
      Prop("active") { (v: HyperTideView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperTideView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperTideView, value: Bool) in v.contrast = value }
      Prop("expanded") { (v: HyperTideView, value: Bool) in v.expanded = value }
      OnViewDidUpdateProps { (view: HyperTideView) in view.update() }
    }
  }
}

private final class TideRenderer {
  static let shared = TideRenderer()
  static let worker = DispatchQueue(label: "hyPer.tide", qos: .userInitiated)
  let device: MTLDevice
  let queue: MTLCommandQueue
  let pipeline: MTLRenderPipelineState
  let glyph: MTLTexture

  private init?() {
    guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
    self.device = device
    self.queue = queue
    do {
      let library = try device.makeLibrary(source: tideSource, options: nil)
      let descriptor = MTLRenderPipelineDescriptor()
      descriptor.vertexFunction = library.makeFunction(name: "tideVertex")
      descriptor.fragmentFunction = library.makeFunction(name: "tideFragment")
      descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
      pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    } catch {
      NSLog("hyPer Tide could not prepare lighting: %@", error.localizedDescription)
      return nil
    }
    guard let mark = TideMark.texture(device) else { return nil }
    glyph = mark
  }

  func draw(_ layer: CAMetalLayer, uniforms: [Float]) {
    guard let output = layer.nextDrawable(), let command = queue.makeCommandBuffer() else { return }
    let pass = MTLRenderPassDescriptor()
    pass.colorAttachments[0].texture = output.texture
    pass.colorAttachments[0].loadAction = .dontCare
    pass.colorAttachments[0].storeAction = .store
    guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
    encoder.setRenderPipelineState(pipeline)
    encoder.setFragmentBytes(uniforms, length: uniforms.count * MemoryLayout<Float>.stride, index: 0)
    encoder.setFragmentTexture(glyph, index: 0)
    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    encoder.endEncoding()
    command.present(output)
    command.commit()
  }
}

final class HyperTideView: ExpoView, RestingGlass {
  var amount = 0.0, active = false, light = false, contrast = false, expanded = false
  var scope = "", revision = 0

  private let surface = GlassMetalView()
  private var renderer: TideRenderer?
  private var link: CADisplayLink?
  private var foreground = UIApplication.shared.applicationState == .active
  private var clock = 0.42, previous = 0.0, revealed = 0.0
  private var frameState = TideFrame.resting(0)
  private var rise: TideRise?
  private var touchTime: Double?
  private var shownScope: String?, shownAmount = 0.0, shownRevision = 0
  private var wasActive = false, wasExpanded = false
  private var rate: Float = 0
  private var drawing = false
  private var onscreen = true
  private var idleSince: Double?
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
    TideRenderer.worker.async { [weak self] in
      guard let renderer = TideRenderer.shared else { return }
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
    let size = (min(bounds.width, bounds.height) * traitCollection.displayScale).rounded()
    if size > 0 { surface.metalLayer.drawableSize = CGSize(width: size, height: size) }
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

  func touched() {
    idleSince = nil
    if sleeping { update() }
  }

  // Keep the prior level under the logger. Only a changed log on this same
  // account/day/target can trigger Afterglow, never data hydration or navigation.
  @objc func update() {
    idleSince = nil
    sleeping = false
    guard active, foreground, window != nil, renderer != nil, !bounds.isEmpty, hasDrawableSize else {
      wasActive = false
      stop()
      return
    }
    let now = CACurrentMediaTime()
    if !wasActive { revealed = now }
    if shownScope != scope || reduced {
      rise = nil
      touchTime = nil
      frameState = .resting(amount)
      shownRevision = revision
      shownScope = scope
    } else {
      if amount != shownAmount {
        if revision != shownRevision {
          rise = TideRise(start: max(now, revealed + 0.21), from: frameState, to: amount)
        } else {
          rise = nil
          frameState = .resting(amount)
        }
        shownRevision = revision
      }
      if wasActive && wasExpanded != expanded { touchTime = now }
    }
    shownAmount = amount
    wasActive = true
    wasExpanded = expanded
    if reduced {
      stop()
      render(now)
    } else {
      if link == nil {
        let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
        display.add(to: .main, forMode: .common)
        link = display
        rate = 0
      }
      setRate()
    }
  }

  private func pace(_ wanted: Float) {
    let next: Float = ProcessInfo.processInfo.isLowPowerModeEnabled ? min(wanted, 30) : wanted
    guard let link, next != rate else { return }
    rate = next
    link.preferredFrameRateRange = CAFrameRateRange(minimum: min(30, next), maximum: next, preferred: next)
  }

  /// The food just logged is still rising, or the liquid still rocks from being opened.
  private var stirred: Bool { rise != nil || touchTime != nil }

  private func setRate() {
    pace(stirred ? 120 : 30)
  }

  /// Settled and left alone, the liquid comes to rest until the next touch.
  private func restIfIdle(_ now: Double) {
    guard let since = idleSince else { idleSince = now; return }
    guard now - since >= GlassRest.after else { return }
    sleeping = true
    stop()
  }

  @objc private func tick(_ display: CADisplayLink) {
    let now = display.targetTimestamp
    guard let window, convert(bounds, to: window).intersects(window.bounds.inset(by: UIEdgeInsets(top: window.safeAreaInsets.top, left: 0, bottom: 0, right: 0))) else {
      onscreen = false
      previous = 0
      pace(10)
      restIfIdle(now)
      return
    }
    if !onscreen {
      onscreen = true
      idleSince = nil
    }
    setRate()
    render(now)
    if stirred { idleSince = nil } else { restIfIdle(now) }
  }

  private func render(_ now: Double) {
    let metal = surface.metalLayer
    guard let renderer, (!drawing || reduced), metal.drawableSize.width > 0, metal.drawableSize.height > 0 else { return }
    let dt = previous > 0 ? min(0.083, max(0, now - previous)) : 0
    previous = now
    if let rise {
      if now >= rise.end {
        self.rise = nil
        frameState = .resting(rise.to)
        setRate()
      } else {
        frameState = rise.sample(now)
      }
    }
    var rock = frameState.rock
    if let touchTime {
      let t = now - touchTime
      rock += 0.65 * sin(t * 10) * exp(-2.55 * t)
      if t > 1.8 { self.touchTime = nil; setRate() }
    }
    let f = frameState
    let drift = f.progress >= 1 ? 0.44 + 0.56 * exp(-1.93 * f.age) : (rise == nil && touchTime == nil ? 0.76 : 1)
    clock += dt * drift
    let values = [Double(metal.drawableSize.width), clock, f.progress, f.height, f.surge,
                  rock, f.seal, f.pulse, light ? 1 : 0, f.age, contrast ? 1 : 0].map(Float.init)
    drawing = true
    TideRenderer.worker.async { [weak self] in
      renderer.draw(metal, uniforms: values)
      DispatchQueue.main.async { [weak self] in self?.drawing = false }
    }
  }
}
