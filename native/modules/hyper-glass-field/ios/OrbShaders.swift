// The days before today as small orbs of the glass Fuel's is made of, cooled. Each stands as
// full as its day was, and one that reached its target still holds an ember. A day with
// nothing logged is an empty orb. Values are display-referred, as Tide's are.
let orbSource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 orbVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

struct Orbs {
  float width, height;
  // How many, and the space between two of them, in pixels.
  float count, gap;
  float time, light, contrast;
};
// How full, how much of an ember it holds, how red that is, and how far it has stepped back for a chosen one.
struct Orb { float level, ember, over, quiet; };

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
// The block's smoked tones, so the days are one set without being copies.
static float3 tone(int i){
  i=i%5;
  return i==0?float3(.40,.43,.465):i==1?float3(.36,.345,.345):i==2?float3(.33,.36,.41):i==3?float3(.42,.385,.35):float3(.37,.39,.42);
}

fragment float4 orbFragment(float4 position [[position]],
                            constant Orbs &v [[buffer(0)]],
                            constant Orb *orbs [[buffer(1)]]) {
  float across=(v.width-v.gap*(v.count-1.))/v.count,pitch=across+v.gap;
  int index=int(floor(position.x/pitch));
  if(index<0||index>=int(v.count))return float4(0.);
  float size=min(across,v.height);
  float2 p=float2(position.x-(float(index)*pitch+across*.5),v.height*.5-position.y)*2./(size*.97);
  float w=2./(size*.97),r=length(p);
  if(r>1.+w)return float4(0.);
  Orb orb=orbs[index];
  bool light=v.light>.5;
  float x=p.x,y=p.y,z=sqrt(max(0.,1.-r*r)),t=v.time+float(index)*2.7;
  float edge=1.-r,limb=smoothstep(.42,1.,r),a=atan2(y,x+.00001);
  float sway=.055*sin(v.time*.31)+.030*sin(t*.53);

  // The empty orb: clear glass, gathering at its edge.
  float key=bell(turn(a,2.25+.12*sin(t*.4)),.62)+.60*bell(turn(a,-.72),.55);
  float3 clear=light?float3(.885,.883,.866):float3(.030,.032,.038);
  clear+=(light?float3(-.12,-.118,-.11):float3(.085,.090,.100))*limb*limb*(.55+.45*sat(.5-.5*y));
  clear+=(light?float3(.09):float3(.075,.079,.086))*bell(.8*y-.5*x-.72+sway,.20)*r;
  float3 c=clear;

  // What was eaten, level but for a slow sway, seen from a little above.
  float h=mix(-1.02,1.02,orb.level);
  float wide=sqrt(max(0.,1.-h*h)),calm=smoothstep(0.,.45,wide);
  float slope=(.045*sin(t*.62)+.018*sin(t*1.13))*calm*x;
  float ripple=.012*sin(5.*x+t*.9)*calm;
  float open=.13*wide*sqrt(max(0.,1.-x*x/max(.0001,wide*wide)));
  float front=h+slope+ripple-open,rear=h+slope+ripple+open;
  float aa=w*1.1,has=smoothstep(.004,.02,orb.level);
  float under=smoothstep(-aa,aa,front-y)*has,face=smoothstep(-aa,aa,rear-y)*has*(1.-under);
  float3 smoke=tone(index);
  if(light)smoke=mix(float3(.44,.455,.475),smoke,.6)*.86;
  float lx=x-.10*y+sway;
  float shine=.62*bell(lx+.42,.27)+.46*bell(lx-.56,.10)+.24*bell(lx,.62);
  float up=sat(.5+.5*y);
  float3 glass=smoke*(.24+.12*up+.98*shine)*(1.-.46*limb*limb);
  // The layers it was laid down in.
  float layer=(y-slope+.05*sin(2.6*x+float(index)))*2.6+float(index)*.37,into=fract(layer);
  glass*=.88+.20*hash(float2(floor(layer),float(index)));
  glass+=smoke*.30*bell(min(into,1.-into),.03+w*2.6)*(.25+shine);
  if(orb.ember>.002){
    // It is still lit all the way up, brightest low in the glass, and cooled around its edge.
    float2 q=p*1.6+float2(float(index)*3.1,0.);
    float roll=noise(q+float2(0.,t*.10))*.65+noise(q*2.3-float2(t*.07,0.))*.35;
    float bed=.30+.70*smoothstep(.95,-.80,y+.30*(roll-.5)-.12*x*x);
    float heart=orb.ember*bed*smoothstep(.05,.95,z)*(.62+.46*roll);
    float3 deep=mix(float3(.22,.040,.024),float3(.22,.010,.018),orb.over);
    float3 warm=mix(float3(.64,.155,.048),float3(.54,.030,.036),orb.over);
    float3 hot=mix(float3(1.,.50,.20),float3(.96,.20,.13),orb.over);
    float3 ember=mix(mix(deep,warm,sat(heart*1.15)),hot,pow(sat(heart),3.4)*.62);
    ember*=.66+.50*shine+.10*up;
    glass=mix(glass*mix(float3(1.),float3(1.,.80,.72),orb.ember),ember+glass*.42*(1.-heart),smoothstep(.03,.42,heart));
  }
  glass*=1.-.20*bell(front-y-.05,.05)*calm;
  float3 top=smoke*(.46+.85*bell(x+.30+sway,.42))+mix(float3(.20,.055,.02),float3(.18,.015,.015),orb.over)*orb.ember;
  c=mix(c,top,face*calm);
  c=mix(c,glass,under);
  float3 lip=mix(float3(.72,.76,.80),float3(1.,.74,.56),orb.ember*.5);
  c+=lip*has*calm*(.34*bell(y-front,.012+w)+.20*bell(y-rear,.010+w))*(.35+.65*shine)*(light?.7:1.);

  // The orb's own surface.
  c+=(light?float3(.16):float3(1.))*(.10+.18*v.contrast+.50*key)*bell(edge-.045,.022+w);
  c+=(light?float3(.5):float3(.22,.23,.25))*bell(x+.40,.17)*bell(y-.50,.12)*(.6+.4*z);
  if(light)c-=float3(.15+.22*v.contrast)*bell(edge-.012,.03+w);
  c=mix(c,clear,.66*orb.quiet);
  c+=(fract(52.982*fract(dot(position.xy,float2(.06711,.00583))))-.5)*.012;
  float cover=1.-smoothstep(1.-w,1.+w*.5,r);
  return float4(clamp(c,0.,1.)*cover,cover);
}
"""
