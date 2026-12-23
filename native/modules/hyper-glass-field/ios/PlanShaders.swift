// A program's days: each a block of clear glass with a layer for every set planned, waiting to be
// poured. The one in front stands large, and every day stands small in a row at the foot of the page.
let planSource = pourSource + """
struct Slab {
  // Where it stands: left, top, width and height, in pixels.
  float4 rect;
  // 0 a block, 1 a glow; how solid; then its reflection's depth in pixels, and how bright.
  float4 kind;
  // Block: its layers, 1 when there are any, its own seconds of moving light. Glow: its colour and strength.
  float4 look;
  // Where its tones start, where its layers' own places start, and whether it has those.
  float4 more;
};

struct SlabAt {
  float4 position [[position]];
  float2 at;
  uint index [[flat]];
};

vertex SlabAt planVertex(uint v [[vertex_id]], uint i [[instance_id]],
                         constant float4 &page [[buffer(0)]], constant Slab *slabs [[buffer(1)]]) {
  Slab s = slabs[i];
  float2 at = float2(v & 1, v >> 1) * (s.rect.zw + float2(0., s.kind.z));
  float2 place = (s.rect.xy + at) / page.xy;
  return {float4(place.x * 2. - 1., 1. - place.y * 2., 0., 1.), at, i};
}

fragment float4 planFragment(SlabAt in [[stage_in]], constant float4 &page [[buffer(0)]], constant Slab *slabs [[buffer(1)]],
                             constant uchar *tones [[buffer(2)]], constant float4 *each [[buffer(3)]]) {
  constant Slab &s = slabs[in.index];
  float light = page.z;
  float2 size = s.rect.zw;
  if (s.kind.x > .5) {
    float far = 1. - length(in.at / size * 2. - 1.);
    if (far <= 0.) return float4(0.);
    float a = s.look.w * pow(far, 2.2);
    // In the dark it is only light: it adds to what is behind it.
    return float4(s.look.rgb * a, a * light);
  }
  float2 at = in.at;
  // Under its foot, the floor shows it again, upside down and fading.
  float foot = size.y - size.x * .0225, below = 1.;
  if (at.y > foot + .5) {
    if (s.kind.z <= 0.) return float4(0.);
    below = s.kind.w * max(0., 1. - (at.y - foot) / s.kind.z);
    at.y = 2. * foot - at.y;
    if (below <= 0. || at.y < 0.) return float4(0.);
  }
  float count = s.look.x;
  float etched = count > .5 ? s.look.y : 0.;
  float live = count > .5 ? s.more.z : 0.;
  Pour pour = {size.x, size.y, 8., 0., max(1., count), 0., 0., 0., 0., 0., light, 0., s.look.z, 0., etched, 0., 1.,
               tones + uint(s.more.x), each + uint(s.more.y), live, .9, page.w};
  float4 c = pour.draw(at);
  if (count > .5 && live > 0. && c.a > 0.) {
    float z = pour.shine(at);
    // The others step back, and the one chosen has the light.
    float back = 1. - .70 * max(0., -z);
    c *= float4(float3(back), mix(1., back, light));
    c.rgb = mix(min(c.rgb * (1. + .50 * max(0., z)), c.a), c.rgb * mix(1., c.rgb / max(.001, c.a), .34 * max(0., z)), light);
  }
  return c * s.kind.y * below;
}
"""
