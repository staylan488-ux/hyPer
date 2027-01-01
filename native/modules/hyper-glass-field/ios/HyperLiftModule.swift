import ExpoModulesCore
import Metal
import simd
import UIKit

public class HyperLiftModule: Module {
  public func definition() -> ModuleDefinition {
    Name("HyperLift")
    View(HyperLiftView.self) {
      Events("onReady", "onEnd", "onStop", "onTap", "onFail")
      Prop("lift") { (v: HyperLiftView, value: String) in v.lift = value }
      Prop("label") { (v: HyperLiftView, value: String) in v.label = value }
      Prop("revealed") { (v: HyperLiftView, value: Bool) in v.revealed = value }
      Prop("playing") { (v: HyperLiftView, value: Bool) in v.playing = value }
      Prop("active") { (v: HyperLiftView, value: Bool) in v.active = value }
      Prop("light") { (v: HyperLiftView, value: Bool) in v.light = value }
      Prop("contrast") { (v: HyperLiftView, value: Bool) in v.contrast = value }
      Prop("ink") { (v: HyperLiftView, value: UIColor) in v.ink = value }
      Prop("line") { (v: HyperLiftView, value: UIColor) in v.line = value }
      OnViewDidUpdateProps { (view: HyperLiftView) in view.update() }
    }
  }
}

/// The programs and the lifts that are on screen now. Read on `GlassPen.worker` alone.
private enum LiftShelf {
  static let tools = LiftWorld.Tools()
  private static let scenes = NSMapTable<NSString, LiftScene>(keyOptions: .copyIn, valueOptions: .weakMemory)

  static func world(_ name: String) -> LiftWorld? {
    guard let tools else { return nil }
    if let scene = scenes.object(forKey: name as NSString) { return LiftWorld(tools: tools, scene: scene) }
    let home = Bundle(for: HyperLiftView.self)
    let bundle = home.url(forResource: "HyperGlassFieldResources", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? home
    func read(_ name: String) -> Data? { bundle.url(forResource: name, withExtension: "bin").flatMap { try? Data(contentsOf: $0) } }
    guard let lifter = read("lifter"), let movement = read(name),
          let scene = LiftScene(device: tools.device, lifter: lifter, movement: movement) else {
      NSLog("hyPer Lift could not read %@", name)
      return nil
    }
    scenes.setObject(scene, forKey: name as NSString)
    return LiftWorld(tools: tools, scene: scene)
  }
}

/// A rep of a lift that can be looked at from anywhere: drag across it to turn it, pinch to come
/// closer, tap twice to go back to where it opened. The line under it is the rep, to move through by
/// hand. A drag that starts up or down is still the page's. It plays one rep when asked, and draws only
/// while something moves.
final class HyperLiftView: ExpoView, UIGestureRecognizerDelegate {
  let onReady = EventDispatcher(), onEnd = EventDispatcher(), onStop = EventDispatcher(), onTap = EventDispatcher(), onFail = EventDispatcher()

  var lift = "", label = ""
  var playing = false, active = true, light = false, contrast = false
  /// Whatever stood in for it goes in the same update, so there is never both, or neither.
  var revealed = false
  var ink = UIColor.label, line = UIColor.separator

  private let surface = GlassMetalView()
  private let slider = UISlider()
  private var world: LiftWorld?
  private var asked = ""
  private var link: CADisplayLink?
  private var foreground = UIApplication.shared.applicationState != .background

  private var time = 0.0
  private var gaze = LiftGaze()
  /// Still turning after the finger has left, in radians a second.
  private var spin = SIMD2<Float>(0, 0)
  /// On its way back to where it opened, from here, and how far along.
  private var going: (from: LiftGaze, part: Double)?
  private var running = false
  private var last = 0.0
  private var stale = true, drawing = false, shown = false

  private lazy var turning = UIPanGestureRecognizer(target: self, action: #selector(turned(_:)))
  private lazy var moving = UIPanGestureRecognizer(target: self, action: #selector(moved(_:)))
  private lazy var pinching = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))

  static let sliderHeight = 44.0
  private static let closest: Float = 3.5

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    let metal = surface.metalLayer
    surface.isOpaque = false
    metal.isOpaque = false
    metal.pixelFormat = LiftWorld.color
    metal.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
    surface.alpha = 0
    addSubview(surface)

    turning.maximumNumberOfTouches = 1
    moving.minimumNumberOfTouches = 2
    let twice = UITapGestureRecognizer(target: self, action: #selector(backToStart))
    twice.numberOfTapsRequired = 2
    let once = UITapGestureRecognizer(target: self, action: #selector(tapped))
    once.require(toFail: twice)
    for gesture in [turning, moving, pinching, twice, once] {
      gesture.delegate = self
      surface.addGestureRecognizer(gesture)
    }

    slider.addTarget(self, action: #selector(scrubbed), for: .valueChanged)
    slider.addTarget(self, action: #selector(scrubBegan), for: .touchDown)
    slider.accessibilityLabel = "Rep"
    addSubview(slider)

    surface.isAccessibilityElement = true
    surface.accessibilityTraits = .image
    surface.accessibilityCustomActions = [
      action("Turn left") { $0.look(turn: $0.gaze.turn - .pi / 4) },
      action("Turn right") { $0.look(turn: $0.gaze.turn + .pi / 4) },
      action("Come closer") { $0.look(zoom: min(Self.closest, $0.gaze.zoom * 1.5)) },
      action("Back to the opening view") { $0.backToStart() },
    ]

    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(suspend), name: UIApplication.willResignActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
    // Turned on mid-rep, it stops. Already on, a rep someone asked for still plays.
    center.addObserver(self, selector: #selector(calmed), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
  }

  private func action(_ name: String, _ run: @escaping (HyperLiftView) -> Void) -> UIAccessibilityCustomAction {
    UIAccessibilityCustomAction(name: name) { [weak self] _ in
      guard let self else { return false }
      run(self)
      return true
    }
  }

  deinit { link?.invalidate() }

  // MARK: What the page asks for

  func update() {
    slider.minimumTrackTintColor = ink
    slider.maximumTrackTintColor = line
    surface.accessibilityLabel = label
    surface.alpha = revealed ? 1 : 0
    if asked != lift, !lift.isEmpty { load(lift) }
    if playing != running {
      running = playing
      if running, let world, time >= world.scene.seconds - 0.001 { time = 0 }
      last = 0
    }
    stale = true
    wake()
  }

  private func load(_ name: String) {
    asked = name
    GlassPen.worker.async { [weak self] in
      let world = LiftShelf.world(name)
      DispatchQueue.main.async {
        guard let self, self.asked == name else { return }
        guard let world else { return self.onFail() }
        self.world = world
        self.surface.metalLayer.device = world.tools.device
        self.slider.maximumValue = Float(world.scene.seconds)
        self.stale = true
        self.wake()
      }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let height = max(0, bounds.height - Self.sliderHeight)
    surface.frame = CGRect(x: 0, y: 0, width: bounds.width, height: height)
    slider.frame = CGRect(x: 0, y: height, width: bounds.width, height: Self.sliderHeight)
    let scale = traitCollection.displayScale
    let size = CGSize(width: (bounds.width * scale).rounded(), height: (height * scale).rounded())
    if size.width > 0, size.height > 0, surface.metalLayer.drawableSize != size {
      surface.metalLayer.drawableSize = size
      stale = true
    }
    wake()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { rest() } else { stale = true; wake() }
  }

  // MARK: When it draws

  @objc private func suspend() {
    foreground = false
    halt()
    rest()
  }
  @objc private func resume() {
    foreground = true
    stale = true
    wake()
  }

  @objc private func calmed() { if UIAccessibility.isReduceMotionEnabled { halt() } }

  /// Something else took the screen: it stops, and does not start again on its own.
  private func halt() {
    spin = .zero
    guard running else { return }
    running = false
    playing = false
    onStop()
  }

  private func rest() {
    link?.invalidate()
    link = nil
    last = 0
  }

  private func wake() {
    guard world != nil, foreground, window != nil, surface.metalLayer.drawableSize.width > 0 else { return rest() }
    guard link == nil else { return }
    let display = CADisplayLink(target: self, selector: #selector(tick(_:)))
    let most: Float = ProcessInfo.processInfo.isLowPowerModeEnabled ? 60 : 120
    display.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: most, preferred: most)
    display.add(to: .main, forMode: .common)
    link = display
  }

  @objc private func tick(_ display: CADisplayLink) {
    guard let world else { return rest() }
    let now = display.targetTimestamp
    let dt = last > 0 ? min(0.1, max(0, now - last)) : 0
    last = now

    if running {
      if !active || !inSight { halt() } else {
        time += dt
        if time >= world.scene.seconds {
          time = world.scene.seconds
          running = false
          playing = false
          onEnd()
        }
        slider.value = Float(time)
        stale = true
      }
    }
    if spin != .zero {
      gaze.turn += spin.x * Float(dt)
      tip(spin.y * Float(dt))
      spin *= Float(exp(-dt * 4.2))
      if simd_length(spin) < 0.03 { spin = .zero }
      stale = true
    }
    if let way = going {
      let part = min(1, way.part + dt / 0.45), ease = Float(1 - pow(1 - part, 3))
      let to = destination
      gaze.turn = way.from.turn + (to.turn - way.from.turn) * ease
      gaze.tip = way.from.tip + (to.tip - way.from.tip) * ease
      gaze.zoom = way.from.zoom + (to.zoom - way.from.zoom) * ease
      gaze.shift = way.from.shift + (to.shift - way.from.shift) * ease
      going = part < 1 ? (way.from, part) : nil
      stale = true
    }
    if stale { render(world) }
    if !running, spin == .zero, going == nil, !stale { rest() }
  }

  private var inSight: Bool {
    guard let window else { return false }
    return surface.convert(surface.bounds, to: window).intersects(window.bounds.inset(by: UIEdgeInsets(top: window.safeAreaInsets.top, left: 0, bottom: 0, right: 0)))
  }

  private func render(_ world: LiftWorld) {
    guard !drawing else { return }
    drawing = true
    stale = false
    let metal = surface.metalLayer, (time, gaze, light, contrast, first) = (time, gaze, light, contrast, !shown)
    GlassPen.worker.async { [weak self] in
      var drawn = false
      if let output = metal.nextDrawable(), let command = world.tools.queue.makeCommandBuffer() {
        world.draw(time, gaze, light: light, contrast: contrast, into: output.texture, command: command)
        command.present(output)
        if first {
          // Two frames on, its picture is up and it can be shown.
          command.addCompletedHandler { _ in DispatchQueue.main.asyncAfter(deadline: .now() + 0.034) { self?.onReady() } }
        }
        command.commit()
        drawn = true
      }
      DispatchQueue.main.async {
        guard let self else { return }
        self.drawing = false
        if drawn {
          self.shown = true
        } else {
          self.stale = true
          self.wake()
        }
      }
    }
  }

  // MARK: Looking at it

  /// Where `going` goes: the opening view, or what VoiceOver asked for.
  private var destination = LiftGaze()

  private func look(turn: Float? = nil, zoom: Float? = nil) {
    destination = gaze
    if let turn { destination.turn = turn }
    if let zoom { destination.zoom = zoom }
    go()
  }

  @objc private func backToStart() {
    destination = LiftGaze()
    // The short way round.
    gaze.turn = remainder(gaze.turn, 2 * .pi)
    go()
  }

  /// To `destination`, or there at once with Reduce Motion.
  private func go() {
    spin = .zero
    if UIAccessibility.isReduceMotionEnabled {
      gaze = destination
      going = nil
    } else {
      going = (gaze, 0)
    }
    last = 0
    stale = true
    wake()
  }

  @objc private func tapped() { onTap() }

  private func tip(_ by: Float) {
    guard let world else { return }
    gaze.tip = min(world.tips.upperBound, max(world.tips.lowerBound, gaze.tip + by))
  }

  @objc private func turned(_ pan: UIPanGestureRecognizer) {
    // Across the view is a little over half a turn; closer in, the same drag turns it less.
    let each = 3.6 / Float(max(1, surface.bounds.width)) / sqrt(gaze.zoom)
    switch pan.state {
    case .began:
      (spin, going) = (.zero, nil)
    case .changed:
      let by = pan.translation(in: surface)
      pan.setTranslation(.zero, in: surface)
      gaze.turn -= Float(by.x) * each
      tip(Float(by.y) * each)
    case .ended where !UIAccessibility.isReduceMotionEnabled:
      let speed = pan.velocity(in: surface)
      spin = SIMD2(-Float(speed.x), Float(speed.y) * 0.4) * each
      last = 0
    default: break
    }
    stale = true
    wake()
  }

  @objc private func moved(_ pan: UIPanGestureRecognizer) {
    guard pan.state == .changed else { return }
    let by = pan.translation(in: surface), half = Float(max(1, surface.bounds.height / 2))
    pan.setTranslation(.zero, in: surface)
    gaze.shift += SIMD2(-Float(by.x), Float(by.y)) / half
    keepInView()
  }

  @objc private func pinched(_ pinch: UIPinchGestureRecognizer) {
    switch pinch.state {
    case .began: (spin, going) = (.zero, nil)
    case .changed:
      let before = gaze.zoom
      gaze.zoom = min(Self.closest, max(1, before * Float(pinch.scale)))
      pinch.scale = 1
      // What is between the fingers stays between them.
      let at = pinch.location(in: surface), half = Float(max(1, surface.bounds.height / 2))
      let point = SIMD2(Float(at.x - surface.bounds.midX), Float(surface.bounds.midY - at.y)) / half
      let grown = gaze.zoom / before
      gaze.shift = (gaze.shift + point) * grown - point
      keepInView()
    default: break
    }
  }

  private func keepInView() {
    let room = gaze.zoom - 1, aspect = Float(surface.bounds.width / max(1, surface.bounds.height))
    gaze.shift = simd_clamp(gaze.shift, SIMD2(-room * aspect, -room), SIMD2(room * aspect, room))
    stale = true
    wake()
  }

  // MARK: Moving through the rep

  @objc private func scrubBegan() {
    halt()
    // Also when it had ended: it plays on from where the line is left.
    onStop()
  }

  @objc private func scrubbed() {
    halt()
    time = Double(slider.value)
    stale = true
    wake()
  }

  // MARK: Sharing the page

  override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard gesture === turning else { return true }
    // The page's own edge swipe and its scrolling come first.
    if let window, gesture.location(in: window).x < 22 { return false }
    let speed = turning.velocity(in: surface)
    return abs(speed.x) > abs(speed.y)
  }

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    (gesture === moving && other === pinching) || (gesture === pinching && other === moving)
  }

  /// A swipe anywhere on the page goes back on newer systems, and a list scrolls: both wait to hear
  /// that this drag is not a turn.
  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
    guard gesture === turning, other.view !== surface, !(other is UIScreenEdgePanGestureRecognizer) else { return false }
    return other is UIPanGestureRecognizer || other === swipeBack
  }

  private var swipeBack: UIGestureRecognizer? {
    guard #available(iOS 26, *) else { return nil }
    var next: UIResponder? = self
    while let at = next {
      if let stack = (at as? UIViewController)?.navigationController { return stack.interactiveContentPopGestureRecognizer }
      next = at.next
    }
    return nil
  }
}
