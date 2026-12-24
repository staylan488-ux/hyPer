// Body weight as the top of a bed of layered glass, the material of the workout's block. The lit
// edge is the trend itself, so it never moves on its own: only the light and the layers below do.
// It is still hot where it is newest. Values are display-referred, as Tide's are.
let trendSource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 trendVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

struct Trend {
  float width, height;
  // Pixels in a point, how many days, and where along the width the last of them is.
  float scale, count, ends;
  float time, light, contrast;
  // How lit it is, and the flare of a weigh-in just logged.
  float glow, flare;
  // How many points of its top have scrolled out of sight.
  float hidden;
  // Where along the trend the best of them is and how much its copper shows; the same for the one being read.
  float crest, crestGlow, picked, held;
};
// A day: the height of the trend and of its weigh-in in points, and how much of a weigh-in there is.
struct Day { float trend, mark, has, spare; };

static float sat(float x){return clamp(x,0.,1.);}
static float bell(float x,float s){float p=x/s;return exp(-p*p);}
static float hash(float2 p){return fract(sin(dot(p,float2(127.1,311.7)))*43758.5453);}
static float noise(float2 p){
  float2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+float2(1,0)),f.x),mix(hash(i+float2(0,1)),hash(i+float2(1,1)),f.x),f.y);
}
static float cloud(float2 p){return noise(p)*.62+noise(p*2.1+3.7)*.38;}
// The trend at a place from 0 to 1: through every day, and smooth between them.
static float trendAt(constant Day *days,float count,float u){
  float q=sat(u)*(count-1.);
  int last=int(count)-1,i=min(int(q),last);
  float f=q-float(i),a=days[max(0,i-1)].trend,b=days[i].trend,c=days[min(last,i+1)].trend,d=days[min(last,i+2)].trend;
  return b+.5*f*(c-a+f*(2.*a-5.*b+4.*c-d+f*(3.*(b-c)+d-a)));
}
// The block's smoked tones, closer together: this is one piece.
static float3 tone(float band){
  int i=int(band)%5;
  float3 c=i==0?float3(.40,.43,.465):i==1?float3(.36,.345,.345):i==2?float3(.33,.36,.41):i==3?float3(.42,.385,.35):float3(.37,.39,.42);
  return mix(float3(.375,.385,.405),c,.55);
}
static float4 over(float4 under,float3 color,float a){return float4(color*a,a)+under*(1.-a);}

fragment float4 trendFragment(float4 position [[position]],
                              constant Trend &v [[buffer(0)]],
                              constant Day *days [[buffer(1)]]) {
  float2 size=float2(v.width,v.height)/v.scale,p=float2(position.x,v.height-position.y)/v.scale;
  bool light=v.light>.5;
  float x=p.x/size.x,y=p.y,u=x/v.ends,t=v.time;
  float h=trendAt(days,v.count,u),e=.004,to=min(u,1.-e);
  float slope=(trendAt(days,v.count,to+e)-trendAt(days,v.count,to-e))/(2.*e*v.ends*size.x);
  if(u>1.){
    // Past the last day the glass rounds off level, soon enough that it never reads as a forecast.
    float reach=min(12.,2.5/max(.001,abs(slope))),past=exp((v.ends-x)*size.x/reach);
    h+=slope*reach*(1.-past);
    slope*=past;
  }
  // The best of them, and the one being read: how far to the side each is.
  bool best=v.crestGlow>.001,read=v.held>.001;
  float2 top=best?float2(v.crest*v.ends*size.x,trendAt(days,v.count,v.crest)):float2(0.);
  float2 at=read?float2(v.picked*v.ends*size.x,trendAt(days,v.count,v.picked)):float2(0.);
  // Above it, straight up and along the shortest way.
  float above=y-h,d=above/sqrt(1.+slope*slope);
  float2 tip=float2(v.ends*size.x,days[int(v.count)-1].trend);
  float far=length(p-tip);

  float4 c=float4(0.);
  float recent=smoothstep(.45,1.,sat(u)),heat=(.16+.84*recent*recent)*v.glow,burst=1.+.9*v.flare;
  float aa=.35+.6/v.scale,body=smoothstep(-aa,aa,-d);
  // Past the last weigh-in the glass goes on, but the line does not.
  float after=1.-smoothstep(v.ends,v.ends+.055,x);
  float flick=.88+.12*sin(x*8.-t*.4);
  if(body>.001){
    // Its layers follow the top less and less the deeper they lie, and it fades away at its foot.
    float depth=max(0.,-above),q=sat(y/max(1.,h)),down=1.-q;
    float foot=smoothstep(light?.10:.02,light?.70:.62,q);
    float roll=.030*sin(x*7.+t*.22)+.020*sin(x*12.-t*.17+2.);
    float k=6.2*(down+roll*smoothstep(.02,.25,down)*(1.+down*2.2)),band=floor(k),into=fract(k);
    float3 smoke=tone(band);
    float sway=.03*sin(t*.31)+.025*sin(k*1.1+t*.13);
    float shine=.62*bell(x-.17-down*.10+sway,.115)+.50*bell(x-.52+down*.05-sway,.045)+.22*bell(x-.60+down*.05-sway,.13)+.34*bell(x-.88-sway,.09);
    float3 glass=smoke*(.15+.80*shine);
    glass*=.84+.30*hash(float2(band,3.));
    glass*=.80+.40*cloud(float2(x*5.+band*2.3,y*.03+t*.02));
    float seam=bell(min(into,1.-into)*h/6.2,.75);
    glass+=smoke*.50*seam*(.18+shine);
    glass*=1.-.30*bell(into-.96,.10);
    // The heat of the latest weigh-ins, cooling into the past and down into the glass.
    float ember=0.;
    if(heat>.02&&recent>.001){
      float2 w=float2(x*3.4,depth*.020);
      float roil=cloud(w+float2(t*.03,-t*.04))*.7+cloud(w*2.3+float2(5.-t*.02,5.+t*.03))*.3;
      ember=heat*burst*recent*exp(-depth/mix(26.,78.,recent))*(.30+1.15*roil)*(1.-.55*smoothstep(v.ends-.02,1.02,x));
    }
    float3 hot=mix(mix(float3(.17,.028,.018),float3(.62,.145,.045),sat(ember*1.45)),float3(1.,.50,.20),pow(sat(ember),2.4)*.72);
    glass=mix(glass,hot*(.62+.62*shine)+glass*.38,smoothstep(.02,.42,ember));
    glass+=hot*.35*seam*sat(ember*2.);
    if(best){
      // Copper run into the glass under the best of them: a thin vein that wanders as it sinks and cools.
      float deep=sat(depth/70.),side=p.x-top.x-(noise(float2(depth*.040+3.1,t*.045))-.5)*20.*deep;
      float vein=bell(side,1.15+2.6*deep)*exp(-depth/62.),near=bell(side,9.+16.*deep)*exp(-depth/44.);
      float3 fire=mix(float3(.86,.36,.12),float3(1.,.78,.46),sat(vein*vein*1.2));
      glass=mix(glass,glass*.55+fire*(.74+.30*shine),sat(vein*.86+near*.30)*v.crestGlow);
      glass+=fire*near*seam*.30*v.crestGlow;
    }
    if(read){
      // Light let down through the layers, as wide as a hair, and a little of it on the glass beside it.
      float fall=exp(-depth/96.);
      glass+=float3(1.,.86,.72)*(bell(p.x-at.x,.60+.20*v.contrast)*(.58+.24*v.contrast)+bell(p.x-at.x,12.)*.085)*fall*v.held;
    }
    float3 rim=mix(float3(.74,.80,.88),float3(1.,.80,.62),heat);
    glass+=rim*bell(d+2.,2.4)*(.08+.30*heat)*flick*mix(.10,1.,after);
    float a=body*foot;
    c=float4(clamp(glass,0.,1.)*a,a);
  }

  // The light it gives the air above it.
  float air=((exp(-max(0.,d)/8.)*.12+exp(-max(0.,d)/32.)*.08)*heat*recent*flick*mix(.35,1.,after)*(1.-body)
    +(bell(far,11.)*.50+bell(far,38.)*.15)*v.glow)*burst;
  float3 flame=float3(.93,.35,.128);
  if(light)c=over(c,float3(.97,.50,.25),sat(air*.85));else c.rgb+=flame*air;
  // The trend.
  float edge=bell(d,.80+.25*v.contrast);
  if(light)c=over(c,mix(float3(.30,.31,.33),float3(.98,.52,.24),heat),sat(edge)*(.55+.45*heat)*mix(.25,1.,after));
  else c.rgb+=mix(float3(.74,.80,.88),float3(1.,.80,.62),heat)*edge*((.40+.60*heat+.30*v.contrast)*flick*mix(.10,1.,after)+.10);
  // The weigh-ins it was drawn from, fainter the older they are.
  // A single weigh-in is already marked by the bright tip at v.ends.
  if(v.count>1.5){
    float q=u*(v.count-1.);
    int near=int(round(q));
    for(int i=max(0,near-1);i<=min(int(v.count)-1,near+1);i++){
      float r=length(p-float2(float(i)/max(1.,v.count-1.)*v.ends*size.x,days[i].mark));
      float dot=smoothstep(1.55,.55,r)*days[i].has*(.30+.70*sat(u))*(.40+.35*v.contrast);
      if(dot>.001)c=over(c,mix(light&&body<.5?float3(.24,.24,.25):float3(.72,.76,.82),float3(1.,.82,.66),light&&body<.5?0.:sat(u*u)*v.glow),dot);
    }
  }
  if(best){
    // Its ember, set in the edge.
    float r=length(p-top);
    float warm=(bell(r,13.)*.26+bell(r,30.)*.07)*v.crestGlow*(1.-body*.5);
    if(light)c=over(c,float3(.86,.44,.20),sat(warm*.9));else c.rgb+=float3(.86,.36,.12)*warm;
    c=over(c,mix(float3(.80,.36,.14),float3(1.,.76,.48),bell(r,1.7)),smoothstep(3.7,2.5,r)*v.crestGlow);
  }
  if(read){
    // Above the glass the hair of light goes out quickly, short of the words.
    float hair=bell(p.x-at.x,.60+.20*v.contrast)*exp(-max(0.,above)/26.)*(1.-body)*v.held;
    if(light)c=over(c,float3(.52,.30,.17),sat(hair*(.62+.30*v.contrast)));else c.rgb+=float3(1.,.86,.72)*hair*(.50+.30*v.contrast);
    float r=length(p-at);
    float warm=(bell(r,12.)*.34+bell(r,34.)*.10)*v.held*(1.-body*.4);
    if(light)c=over(c,float3(.97,.50,.25),sat(warm*.85));else c.rgb+=float3(.93,.35,.128)*warm;
  }
  // The latest of them.
  c=over(c,float3(1.,.95,.89),sat(bell(far,2.9*(1.+.5*v.flare))*1.35)*v.glow);
  if(read){
    float r=length(p-at);
    if(light)c=over(c,float3(.62,.27,.10),smoothstep(5.2,4.0,r)*v.held*.85);
    c=over(c,float3(1.,.95,.89),smoothstep(3.9,2.7,r)*v.held);
  }
  float grain=(fract(52.982*fract(dot(position.xy,float2(.06711,.00583))))-.5)*.010;
  c.rgb=clamp(c.rgb+grain*sat(max(c.a,air*8.)),0.,1.);
  // It dissolves as it scrolls away instead of being cut off by the edge of the page.
  return v.hidden>0.?c*smoothstep(0.,1.,(size.y-p.y-v.hidden)/min(64.,v.hidden)):c;
}
"""
