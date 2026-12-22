// History's month: every workout a small block of the finish page's glass and every run or swim
// a pebble, standing on a shelf or up close. One pass draws them all, so they can move together.
let shelfSource = pourSource + """
struct Piece {
  // Where it stands: left, top, width and height, in pixels.
  float4 rect;
  // 0 a block, 1 a pebble, 2 a glow; how solid; then its reflection's depth in pixels, and how bright.
  float4 kind;
  // Block: layers filled, layers in all, how far its records are lit, how warm it still is. Glow: its colour and strength.
  float4 look;
  // Where its tones start, how far they step back, and its own seconds of moving light.
  float4 more;
};

struct PieceAt {
  float4 position [[position]];
  float2 at;
  uint index [[flat]];
};

vertex PieceAt shelfVertex(uint v [[vertex_id]], uint i [[instance_id]],
                           constant float4 &page [[buffer(0)]], constant Piece *pieces [[buffer(1)]]) {
  Piece p = pieces[i];
  float2 at = float2(v & 1, v >> 1) * (p.rect.zw + float2(0., p.kind.z));
  float2 place = (p.rect.xy + at) / page.xy;
  return {float4(place.x * 2. - 1., 1. - place.y * 2., 0., 1.), at, i};
}

// A run or a swim: a smooth pebble of water-coloured glass, longer for more time.
struct Pebble {
  float2 size;
  float lightMode, time;

  float bell(float x,float s){float p=x/s;return exp(-p*p);}
  float hash(float2 p){return fract(sin(dot(p,float2(127.1,311.7)))*43758.5453);}
  float noise(float2 p){
    float2 i=floor(p),f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+float2(1,0)),f.x),mix(hash(i+float2(0,1)),hash(i+float2(1,1)),f.x),f.y);
  }
  float4 draw(float2 pixel){
    float2 p=(pixel-size*.5)/(size*.5*.97);
    p.y=-p.y;
    // Flat-footed, so it sits.
    float2 q=float2(p.x*(1.+.05*p.y),p.y<0.?p.y*(1.-.10*p.x*p.x):p.y);
    float r=pow(pow(abs(q.x),2.3)+pow(abs(q.y),2.3),1./2.3),w=2./size.y;
    if(r>1.+w)return float4(0.);
    float z=sqrt(max(0.,1.-r*r)),large=smoothstep(90.,330.,size.y);
    float3 deep=mix(float3(.085,.115,.150),float3(.52,.58,.64),lightMode),body=mix(float3(.270,.335,.410),float3(.72,.76,.80),lightMode);
    // What is inside bends round it, and light moves slowly through.
    float2 s=p*(1.25-.45*z);
    float wave=s.y*2.6+.42*sin(s.x*2.1+time*.30)+.22*sin(s.x*4.3-time*.21+1.3)+.30*noise(s*1.7+time*.05);
    float ribbon=pow(.5+.5*sin(wave*2.1-time*.24),6.)+.6*pow(.5+.5*sin(wave*3.3+time*.17+2.),9.);
    float3 c=mix(deep,body,.24+.38*z+.30*smoothstep(-.9,.9,p.y));
    c+=body*mix(.12,.62,large)*ribbon*(.30+.70*z);
    c+=float3(.55,.62,.70)*large*.20*bell(abs(fract(wave*.72)-.5),.018)*z*(.4+ribbon);
    // A window's light on top, and what it gathers at the foot.
    c+=float3(.62,.70,.78)*mix(1.,.5,lightMode)*(.30*bell(length((p-float2(-.30,.52))*float2(.8,1.5)),.34)+.24*bell(p.y+.66+.22*p.x*p.x,.15)*(1.-.5*abs(p.x)));
    c*=1.-.34*bell(r-.84,.10)*mix(1.,.4,lightMode);
    c+=float3(.78,.84,.90)*mix(.72,.35,lightMode)*bell(r-.955,mix(.07,.026,large))*(.20+.80*smoothstep(-.3,.95,p.y+.25*p.x));
    c+=(hash(pixel)-.5)*.010;
    float alpha=1.-smoothstep(1.-w,1.+w*.3,r);
    return float4(clamp(c,0.,1.)*alpha,alpha);
  }
};

// Today's block is still warm: its newest layers glow, and the heat fades down through the ones under them.
float4 warmed(float4 c, float2 at, float heat, float time, float lightMode) {
  if(heat<=0.||c.a<=0.||at.y>.62)return c;
  float x=at.x-.5,y=at.y;
  float roil=.80+.20*sin(x*5.+y*9.+1.+time*.40)*sin(y*7.-x*3.-time*.30);
  float f=heat*pow(1.-y/.62,1.5)*roil*(1.-1.3*x*x);
  float seen=dot(c.rgb,float3(1./3.)),hot=min(1.,f*1.05);
  float3 fire=float3(.30+.70*min(1.,hot*1.15),.05+.38*hot*hot,.02+.13*hot*hot*hot);
  float gain=mix(.34,.75,lightMode)+1.55*seen*mix(1.,.45,lightMode);
  return float4(clamp(mix(c.rgb,fire*gain*c.a+seen*float3(0.,.10,.08),min(1.,f*1.25)),0.,c.a),c.a);
}

fragment float4 shelfFragment(PieceAt in [[stage_in]], constant float4 &page [[buffer(0)]],
                              constant Piece *pieces [[buffer(1)]], constant uchar *tones [[buffer(2)]]) {
  constant Piece &p = pieces[in.index];
  float light = page.z;
  float2 size = p.rect.zw;
  if (p.kind.x > 1.5) {
    float far = 1. - length(in.at / size * 2. - 1.);
    if (far <= 0.) return float4(0.);
    float a = p.look.w * pow(far, 2.2);
    // In the dark it is only light: it adds to what is behind it.
    return float4(p.look.rgb * a, a * light);
  }
  bool pebble = p.kind.x > .5;
  float2 at = in.at;
  // Under its foot, the shelf shows it again, upside down and fading.
  float foot = size.y - size.x * (pebble ? .012 : .0225), below = 1.;
  bool under = at.y > foot + .5;
  if (under) {
    if (p.kind.z <= 0.) return float4(0.);
    below = p.kind.w * max(0., 1. - (at.y - foot) / p.kind.z);
    at.y = 2. * foot - at.y;
    if (below <= 0. || at.y < 0.) return float4(0.);
  }
  float4 c;
  if (pebble) {
    Pebble bead = {size, light, p.more.z};
    c = bead.draw(at);
  } else {
    float level = p.look.x, total = max(1., p.look.y);
    Pour pour = {size.x, size.y, 8., level, total, level, 0., 0., 0., 0., light, 0., p.more.z, p.look.z, 0., p.more.y, 1., tones + uint(p.more.x)};
    c = warmed(pour.draw(at), at / size, p.look.w, p.more.z, light);
  }
  return c * p.kind.y * below;
}
"""
