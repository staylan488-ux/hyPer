// Progress's figure: clear glass in the shape of a body, its muscles cast in it.
// A muscle turns from clear to solid smoked glass as its planned sets are done,
// and holds some heat for a while after it is trained. The two views are baked
// (BodyFigure); this lights them. Values are display-referred, as Tide's are.
let bodySource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 bodyVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

struct Body {
  float width, height;
  // Pixels to a figure unit, and the space between the two figures.
  float scale, gap;
  float time, light, contrast;
  // How much of the glow around the warm muscles has come up.
  float glow;
  // The baked half figure, in units, and where its box starts.
  float half_, tall, top;
};
// For each muscle: how much of its plan is done, how warm it is, and how far it has stepped back for a chosen one.
struct Muscle { float share, heat, quiet, unused; };

constexpr sampler soft_(coord::normalized, filter::linear, address::clamp_to_edge);
static float sat(float x){return clamp(x,0.,1.);}
static float bell(float x,float s){float p=x/s;return exp(-p*p);}
// How far one direction is from another, the short way round.
static float turn(float a,float b){return atan2(sin(a-b),cos(a-b));}
static float hash(float2 p){return fract(sin(dot(p,float2(127.1,311.7)))*43758.5453);}
static float noise(float2 p){
  float2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+float2(1,0)),f.x),mix(hash(i+float2(0,1)),hash(i+float2(1,1)),f.x),f.y);
}
// The block's smoked tones, close enough to read as one body.
static float3 tone(uint i){
  i=i%5;
  return i==0?float3(.40,.43,.465):i==1?float3(.30,.315,.35):i==2?float3(.43,.385,.345):i==3?float3(.33,.36,.41):float3(.37,.33,.315);
}

fragment float4 bodyFragment(float4 position [[position]],
                             constant Body &v [[buffer(0)]],
                             constant Muscle *muscles [[buffer(1)]],
                             texture2d_array<uint> ids [[texture(0)]],
                             texture2d_array<float> edges [[texture(1)]],
                             texture2d_array<float> normals [[texture(2)]],
                             texture2d_array<float> glows [[texture(3)]]) {
  float2 at=float2(position.x-v.width*.5,position.y-(v.height-v.tall*v.scale)*.5)/v.scale;
  uint view=at.x<0.?0:1;
  // Across from this figure's midline; the baked half is its right.
  float across=at.x+(view==0?1.:-1.)*(v.gap*.5+v.half_),side=across<0.?-1.:1.;
  float2 uv=float2(abs(across)/v.half_,at.y/v.tall);
  if(uv.x>=1.||uv.y<0.||uv.y>=1.)return float4(0.);
  float px=1./v.scale;
  float4 edge=edges.sample(soft_,uv,view);
  float bodyEdge=edge.x*4.-1.;
  float cover=smoothstep(-px*.6,px*.6,bodyEdge);
  if(cover<=0.)return float4(0.);
  bool light=v.light>.5;
  float2 p=float2(across,at.y+v.top);
  float4 facing4=normals.sample(soft_,uv,view)*(32767./32760.);
  float2 bare=float2(facing4.x*side,facing4.y);
  float bareZ=sqrt(max(0.,1.-dot(bare,bare)));

  // The studio's two lights wander a little, so the glass is never quite still.
  float sway=.055*sin(v.time*.31)+.030*sin(v.time*.53+p.y*.03);

  // The bare figure: clear glass that gathers at its edges. The parts with nothing to train fade.
  float rim=pow(1.-bareZ,1.7);
  float away=max(smoothstep(27.,12.,p.y),smoothstep(176.,204.,p.y));
  float body=mix(1.,.20,away);
  float ln=bare.x*.86+p.x/90.+sway;
  float lit=.62*bell(ln+.50,.20)+.50*bell(ln-.62,.09)+.10*bell(ln,.8);
  float3 page=light?float3(.945,.941,.925):float3(0.);
  float3 clear=light?float3(.885,.883,.866):float3(.036,.038,.044);
  clear+=(light?float3(-.13,-.128,-.12):float3(.12,.126,.138))*rim*rim*1.1+(light?float3(.085):float3(.105,.110,.120))*lit;
  clear=mix(page,clear,mix(1.,.38,away));
  float3 c=clear;
  float warmHere=0.;

  uint2 cell=uint2(uv*float2(ids.get_width(),ids.get_height()));
  uint m=ids.read(cell,view).x;
  if(m<13){
    Muscle muscle=muscles[m];
    float muscleEdge=edge.y*4.,partEdge=edge.z*4.,deep=sat(edge.w*3./2.7);
    float whole=smoothstep(.10,.30+px,muscleEdge);
    float2 n=float2(facing4.z*side,facing4.w);
    float nz=sqrt(max(0.,1.-dot(n,n))),fres=(1.-nz)*(1.-nz);
    float3 smoke=tone(m);
    if(light)smoke=mix(float3(.44,.455,.475),smoke,.55)*.92;
    float lx=n.x*.95+p.x/90.-.0016*(p.y-90.)+sway*1.3+(hash(float2(m,3.))-.5)*.10;
    float shine=.66*bell(lx+.46,.25)+.52*bell(lx-.60,.10)+.20*bell(lx,.7);
    float up=sat(.5+.5*n.y),facing=pow(sat(.5+.36*n.y-.40*n.x),1.5);
    float share=muscle.share,begun=smoothstep(0.,.06,share);
    float3 glass=smoke*(.26+.16*up+1.04*shine)*(1.-.32*fres)*(light?1.18-.42*share:.62+.62*share);
    // Nothing trained yet: the muscle is only pressed into the clear glass.
    float3 pressed=clear+(light?-1.:1.)*(.010+.020*up*(1.-fres))
      +(light?float3(-.040):float3(.046,.048,.053))*(1.+1.6*v.contrast)*bell(muscleEdge-.40,.24)*(.25+facing)*body;
    c=mix(pressed,glass,begun*(.20+.80*pow(share,.9))*whole);
    // What it still holds from today: deep in the glass, never a coat of paint.
    warmHere=muscle.heat*whole;
    if(warmHere>.002){
      float2 w=float2(p.x+50.,p.y)*.05;
      float roll=smoothstep(.2,.8,noise(w*2.+float2(0.,v.time*.10))*.7+noise(w*4.1-float2(v.time*.08,0.))*.3);
      float core=muscle.heat*pow(deep,1.5)*(.58+.42*roll);
      float3 ember=mix(mix(float3(.115,.036,.028),float3(.56,.135,.045),core),float3(1.,.47,.17),pow(core,2.4)*.62);
      float3 melt=(ember*(.50+.10*up+.95*shine)+float3(1.,.62,.36)*.12*shine*core)*(1.-.30*fres);
      c=mix(c,melt+glass*.30*(1.-core),smoothstep(.02,.55,warmHere)*smoothstep(.10,.62,deep*(.75+.5*roll))*(light?.96:.92));
    }
    // Its rounded edge, lit from above, and a fine gap where the next muscle begins.
    float ledge=bell(muscleEdge-.62,.26+px*.4)*pow(sat(.46*n.y-.44*n.x+.44),2.);
    c+=ledge*(light?.26:.30)*mix(.30,1.,begun)*mix(float3(.92,.96,1.),float3(1.,.66,.42),sat(warmHere*1.6));
    c=mix(c,clear*(light?1.:.90),(1.-whole)*mix(.30,.80+.20*v.contrast,begun));
    c*=1.-(1.-smoothstep(0.,.55+px,partEdge))*mix(.08,.22,begun)*(light?.5:1.);
    c=mix(c,clear,.72*muscle.quiet);
    warmHere*=1.-muscle.quiet;
  }

  // Warmth thrown into the glass around the muscles that hold it.
  float glow=glows.sample(soft_,uv,view).x*v.glow*(1.-smoothstep(0.,.4,warmHere));
  if(light)c*=mix(float3(1.),float3(1.,.86,.80),sat(glow*1.3));
  else c+=float3(.42,.060,.035)*glow*(.30+.55*rim+.3*lit);

  // The outside of the glass: a fine bright rim, as on the block.
  float around=atan2(bare.y,bare.x);
  float key=bell(turn(around,2.25),.70)+.62*bell(turn(around,-.72),.60)+.25*bell(turn(around,.6),.5);
  float line=bell(bodyEdge-.42,.20+px*.6);
  c+=(light?float3(.10):float3(1.))*line*(.16+.20*v.contrast+.52*key)*body;
  if(light)c-=float3(.20+.22*v.contrast)*bell(bodyEdge-.10,.26)*max(body,.6*v.contrast);
  c+=(fract(52.982*fract(dot(position.xy,float2(.06711,.00583))))-.5)*.010;
  return float4(clamp(c,0.,1.)*cover,cover);
}
"""
