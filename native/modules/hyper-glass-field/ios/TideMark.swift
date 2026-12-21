import Metal

/// The same two contours as the hyPer initial. Bake distance and normals once,
/// off the main thread, so light can travel along the strokes at any scale.
enum TideMark {
  static func texture(_ device: MTLDevice) -> MTLTexture? {
    let n = 512, radius = 0.118, scale = 0.02035
    var field = [Double](repeating: radius * radius, count: n * n)
    var crossings = [[Double]](repeating: [], count: n)
    func index(_ x: Double) -> Int { max(0, min(n, Int((x + 0.5) * Double(n)))) }
    func edge(_ start: SIMD2<Double>, _ end: SIMD2<Double>) {
      let a = (start.x - 13) * scale, b = (15.1 - start.y) * scale
      let dx = (end.x - start.x) * scale, dy = (start.y - end.y) * scale
      let denominator = dx * dx + dy * dy
      guard denominator > 0 else { return }
      let left = index(a + min(0, dx) - radius), right = index(a + max(0, dx) + radius)
      for j in index(b + min(0, dy) - radius)..<index(b + max(0, dy) + radius) {
        let y = (Double(j) + 0.5) / Double(n) - 0.5 - b
        if (y < 0) != (y < dy) { crossings[j].append(a + dx * (y / dy)) }
        for i in left..<right {
          let x = (Double(i) + 0.5) / Double(n) - 0.5 - a
          let t = max(0, min(1, (x * dx + y * dy) / denominator))
          let u = x - t * dx, v = y - t * dy, k = j * n + i
          field[k] = min(field[k], u * u + v * v)
        }
      }
    }
    func path(_ x: Double, _ y: Double, _ segments: [[Double]]) {
      var point = SIMD2(x, y)
      for s in segments {
        let start = point, first = SIMD2(s[0], s[1])
        if s.count == 2 {
          edge(start, first)
          point = first
        } else {
          let second = SIMD2(s[2], s[3]), end = SIMD2(s[4], s[5])
          for step in 1...26 {
            let t = Double(step) / 26, u = 1 - t
            let left = start * (u*u*u) + first * (3*u*u*t)
            let next = left + second * (3*u*t*t) + end * (t*t*t)
            edge(point, next)
            point = next
          }
        }
      }
    }
    path(5, 1, [
      [17.1,1], [24.5,1,28,4,27,10], [25.8,17,19.6,20.7,10.3,19.8], [7.95,28],
      [7.55,29.65,8.25,30.2,12.15,30.5], [11.95,31.2], [0,31.2], [0.2,30.5],
      [1.85,30.3,2.5,29.85,3,28], [9.4,4.2], [9.9,2.3,9.4,2,4.8,1.7], [5,1]
    ])
    path(10.6, 18.7, [[17.2,19.7,20.3,16.6,21.6,9.6], [22.7,4.1,21.35,1.9,16.7,1.9], [15.1,1.9], [10.6,18.7]])

    for j in 0..<n {
      let cuts = crossings[j].sorted()
      var count = 0
      for i in 0..<n {
        while count < cuts.count && cuts[count] < (Double(i) + 0.5) / Double(n) - 0.5 { count += 1 }
        let k = j * n + i
        field[k] = sqrt(field[k]) * (count.isMultiple(of: 2) ? 1 : -1)
      }
    }
    func normal(_ k: Int, _ step: Int) -> UInt8 {
      let gradient = (field[k + step] - field[k - step]) * Double(n) / 4
      return UInt8(clamping: Int((127.5 + 127 * gradient).rounded()))
    }
    var data = [UInt8](repeating: 0, count: n * n * 4)
    for k in 0..<field.count {
      let d = Int((32768 + field[k] * 262144).rounded())
      data[4*k] = UInt8(d >> 8)
      data[4*k+1] = UInt8(d & 255)
      if k >= 2*n && k < field.count - 2*n {
        data[4*k+2] = normal(k, 2)
        data[4*k+3] = normal(k, 2*n)
      }
    }
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: n, height: n, mipmapped: false)
    let texture = device.makeTexture(descriptor: descriptor)
    texture?.replace(region: MTLRegionMake2D(0, 0, n, n), mipmapLevel: 0, withBytes: data, bytesPerRow: n * 4)
    return texture
  }
}
