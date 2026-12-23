import Foundation
import Metal

/// Progress's figure, baked from the app's own muscle shapes by
/// native/scripts/bake-body.mjs: the right half of each view, which the shader
/// mirrors. Changing a shape means baking it again.
struct BodyFigure {
  static let muscles = 13

  let width: Int, height: Int
  /// Samples to a figure unit, where the box starts, and the space between the two figures.
  let density: Float, top: Float, gap: Float
  /// Front, then back. `ids`: the muscle at each point, 255 for none.
  let ids: [[UInt8]]

  /// Reads the baked figure and uploads its Metal textures immediately so the raw edge and normal
  /// buffers (~4.8 MB) are discarded right after upload rather than kept in RAM.
  static func load(_ data: Data, device: MTLDevice) -> (figure: BodyFigure, textures: [MTLTexture])? {
    let start = data.startIndex, header = 32
    guard data.count > header else { return nil }
    func number<T>(_ offset: Int, _ type: T.Type) -> T { data[(start + offset)...].withUnsafeBytes { $0.loadUnaligned(as: type) } }
    let width = Int(number(16, UInt16.self))
    let height = Int(number(18, UInt16.self))
    let density = number(20, Float.self)
    let top = number(24, Float.self)
    let gap = number(28, Float.self)
    let cells = width * height, planes = 13
    guard cells > 0, let raw = try? (data[(start + header)...] as NSData).decompressed(using: .zlib), raw.length == cells * planes * 2 else { return nil }
    let bytes = [UInt8](raw as Data)
    var ids: [[UInt8]] = [], edges: [[UInt8]] = [], normals: [[Int16]] = []
    for side in 0..<2 {
      let at = side * cells * planes
      ids.append(Array(bytes[at..<at + cells]))
      var edge = [UInt8](repeating: 0, count: cells * 4)
      var normal = [Int16](repeating: 0, count: cells * 4)
      for k in 0..<4 {
        let from = at + cells * (1 + k), low = at + cells * (5 + 2 * k), high = low + cells
        for cell in 0..<cells { edge[cell * 4 + k] = bytes[from + cell] }
        for row in 0..<height {
          var value: Int16 = 0
          for cell in row * width..<(row + 1) * width {
            value &+= Int16(bitPattern: UInt16(bytes[low + cell]) | UInt16(bytes[high + cell]) << 8)
            normal[cell * 4 + k] = value * 8
          }
        }
      }
      edges.append(edge)
      normals.append(normal)
    }
    func make<T>(_ format: MTLPixelFormat, _ values: [[T]]) -> MTLTexture? {
      let descriptor = MTLTextureDescriptor()
      descriptor.textureType = .type2DArray
      descriptor.pixelFormat = format
      descriptor.width = width
      descriptor.height = height
      descriptor.arrayLength = 2
      guard let texture = device.makeTexture(descriptor: descriptor) else { return nil }
      for (slice, view) in values.enumerated() {
        view.withUnsafeBytes {
          texture.replace(region: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0, slice: slice,
                          withBytes: $0.baseAddress!, bytesPerRow: $0.count / height, bytesPerImage: $0.count)
        }
      }
      return texture
    }
    guard let id = make(.r8Uint, ids), let edge = make(.rgba8Unorm, edges), let normal = make(.rgba16Snorm, normals) else { return nil }
    let figure = BodyFigure(width: width, height: height, density: density, top: top, gap: gap, ids: ids)
    return (figure, [id, edge, normal])
  }

  /// What the warm muscles throw into the glass around them: their heat, blurred, one sample to a unit.
  func glow(_ heat: [Float]) -> (width: Int, height: Int, values: [[Float]]) {
    let step = max(1, Int(density)), w = width / step, h = height / step
    let views = ids.map { id -> [Float] in
      var glow = (0..<w * h).map { cell -> Float in
        let muscle = Int(id[(cell / w * step + step / 2) * width + cell % w * step + step / 2])
        return muscle < heat.count ? heat[muscle] : 0
      }
      for _ in 0..<3 {
        for across in [true, false] {
          let from = glow
          for y in 0..<h {
            for x in 0..<w {
              var sum: Float = 0
              for k in -4...4 {
                // The other half of the body is this one mirrored.
                let i = across ? min(w - 1, x + k < 0 ? -1 - x - k : x + k) : x, j = across ? y : min(h - 1, max(0, y + k))
                sum += from[j * w + i]
              }
              glow[y * w + x] = sum / 9
            }
          }
        }
      }
      return glow
    }
    return (w, h, views)
  }
}
