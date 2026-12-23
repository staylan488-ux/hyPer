// The day's target as one full orb of smoked glass: protein, carbs and fat are its layers, each as big
// as its share of the calories. The same glass as a program's days, and never hot: heat is food eaten.
let sharesSource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 sharesVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

struct Shares {
  float2 center;
  float radius, time, light, contrast, sway;
  // How lit protein, carbs and fat are, from -1 stepped back to 1 chosen.
  float3 lit;
  // The top of each of them, from -1 at the orb's foot to 1 at its crown.
  float3 tops;

  float sat(float x){return clamp(x,0.,1.);}
  float bell(float x,float s){float p=x/s;return exp(-p*p);}
  float hash(float n){return fract(sin(n*127.1+11.7)*43758.5453);}
  float surface(float h,float x,float k){
    float gain=smoothstep(0.,.35,1.-abs(h));
    return h+gain*(.026*sin(x*2.1+6.28*hash(k)+time*.23)+.012*sin(x*4.7+6.28*hash(k+9.)-time*.31)+sway*(.15*x+.06*sin(x*2.6+k)));
  }
  float3 tone(int i){
    float3 dark=i==0?float3(.425,.445,.470):i==1?float3(.425,.372,.330):float3(.262,.290,.330);
    float3 pale=i==0?float3(.725,.735,.745):i==1?float3(.785,.735,.680):float3(.635,.663,.700);
    return mix(dark,pale,light);
  }
  float4 draw(float2 pixel){
    float2 p=(pixel-center)/radius; p.y=-p.y;
    float w=1./radius,aa=max(.0014,w*.8),r=length(p);
    if(r>1.+w)return float4(0.);
    float edge=1.-r,a=atan2(p.y,p.x+.00001),z=sqrt(max(0.,1.-r*r));
    // The wall of the orb bends what is inside it.
    float bevel=smoothstep(.62,1.,r);
    float2 q=p*(1.-.06*bevel*bevel); q.y-=.065*bevel*bevel*p.y*(1.-p.y*p.y)*2.;
    // Each top is a level sheet: its near edge hangs low across the front, its far edge rises behind.
    float3 deep=sqrt(max(float3(0.),1.-q.x*q.x-tops*tops))*.105;
    float3 cut=float3(surface(tops.x,q.x,3.),surface(tops.y,q.x,1.),surface(tops.z,q.x,2.))-deep;
    int k=q.y>cut.y?0:q.y>cut.z?1:2;
    float3 body=tone(k);
    // Fine sheets inside each layer, as in stacked glass.
    float lay=(q.y+.10*sqrt(max(0.,1.-q.x*q.x))+.05*sin(2.3*q.x+.34*time+k*1.7)+.03*sin(4.1*q.x-.27*time+1.3)+.10*q.x*(k==1?-1.:1.))*5.2+k*.37;
    float into=fract(lay),shade=hash(floor(lay)+k*13.);
    float seam=bell(min(into,1.-into),.012+aa*5.2);
    // The studio's lights wander, and two slow ribbons cross with them.
    float lean=q.x-.14*q.y+.12*(hash(k+17.)-.5)+.30*sin(time*.36)+.05*sin(time*.53+k*1.3);
    float soft=.62*bell(lean+.42,.27)+.46*bell(lean-.58,.10)+.20*bell(lean,.62);
    float bend=q.x*2.1-q.y*.55+.42*sin(q.y*2.3+time*.16+k*.8)+.30*sin(q.x*1.7-time*.12+k*.5);
    float ribbon=pow(.5+.5*sin(bend-time*.36),7.)+.55*pow(.5+.5*sin(bend*1.45+time*.27+2.1),10.);
    float3 c=body*(mix(.34,.82,light)+.10*shade+mix(1.02,.27,light)*soft*(.80+.20*shade)+mix(.62,.17,light)*ribbon*(.72+.28*into));
    c+=body*mix(.26,.10,light)*(1.-smoothstep(0.,.5,into))*smoothstep(0.,.03,into)*(.25+soft);
    c+=mix(float3(.17,.175,.185),float3(-.07),light)*seam*(.2+soft);

    float s=2.4*w;
    float shine=mix(mix(lit.z,lit.y,smoothstep(-s,s,q.y-cut.z)),lit.x,smoothstep(-s,s,q.y-cut.y));
    for(int i=0;i<3;i++){
      float up=q.y-cut[i],back=2.*deep[i],face=sat(up/max(.0001,back));
      float on=smoothstep(-aa,aa,up)*(1.-smoothstep(-aa,aa,up-back));
      float3 sheet=tone(i);
      c=mix(c,sheet*mix(.62,1.08,light)+sheet*mix(.95,.22,light)*bell(q.x+.36+.3*face-.25*sin(time*.4),.40),on*mix(.66,.56,light)*(1.-.35*face));
      float line=1.+contrast*.8;
      c+=mix(float3(.44,.45,.47),float3(.30),light)*bell(up,.0042+aa)*(.40+soft)*line*step(-.999,tops[i]);
      c+=mix(float3(.13),float3(-.10),light)*bell(up-back,.0045+aa)*step(.004,back)*line;
      c*=1.-mix(.26,.10,light)*bell(up+.034,.030)*step(-.999,tops[i]);
      // It is the top of its own layer, so it is lit with that one.
      shine=mix(shine,lit[i],.62*smoothstep(-s,s,up)*(1.-smoothstep(-s,s,up-back)));
    }
    // The one being changed is lit from within, and the others step back.
    float chosen=max(0.,shine),dim=max(0.,-shine);
    c*=1.+mix(.62,.02,light)*chosen;
    // Where its lights cross it stays glass, short of white.
    c=mix(c,c/(1.+.30*c*c),chosen*(1.-light));
    c=mix(c,c*c*1.02,.34*chosen*light);
    // Above the last of them the orb is empty.
    float3 air=mix(float3(.036,.038,.045),float3(.885,.884,.868),light)*(1.+mix(.5,-.05,light)*bevel);
    float bare=smoothstep(-aa,aa,q.y-cut.x-2.*deep.x);
    c=mix(c,air,bare);
    c*=1.-mix(.52,.20,light)*pow(bevel,1.6);
    c+=.05*z*bell(length(p-float2(-.34,.42)),.42);
    c=mix(c,c*mix(.26,1.,light),dim*(1.-bare));

    // Its rim, and the two lights that travel round it.
    float glint=bell(a-2.10-.16*sin(time*.4),.46)+.70*bell(a+.72+.16*sin(time*.4),.40);
    float rim=bell(edge-.013,.009+aa);
    c=mix(c,float3(mix(1.,1.-contrast,light)),(mix(.16,.10,light)+.34*contrast+.66*glint*(1.-contrast*light))*rim);
    c+=glint*.17*bell(edge-.045,.016)+glint*.07*bell(edge-.095,.045);
    c-=mix(.03,.10,light)*bell(edge-.048,.030);
    c+=(fract(52.982*fract(dot(pixel,float2(.06711,.00583))))-.5)*.012;
    float alpha=(1.-smoothstep(1.-w*.55,1.+w*.55,r))*mix(1.,.30,dim*(1.-bare)*(1.-.5*rim)*light*(1.-.5*contrast));
    return float4(clamp(c,0.,1.)*alpha,alpha);
  }
};

fragment float4 sharesFragment(float4 position [[position]], constant float *v [[buffer(0)]], constant float4 *each [[buffer(1)]]) {
  // Center x and y, radius, a point in pixels, seconds, light, contrast, sway.
  Shares orb = {float2(v[0], v[1]), v[2], v[4], v[5], v[6], v[7], each[0].xyz, each[1].xyz};
  float2 at = position.xy;
  float light = v[5], R = v[2];
  // What it gives off, and more from the layer that is lit. In the dark it is only light: it adds to what is behind it.
  float far = max(0., 1. - length(at - orb.center) / (R * 1.78));
  float near = max(0., 1. - length((at - float2(orb.center.x, orb.center.y - R * each[0].w)) / float2(R * 1.42, R * .92)));
  float3 glow = mix(float3(.52, .58, .68) * .20 * pow(far, 2.2) + float3(.60, .66, .76) * .22 * each[1].w * pow(near, 2.2), float3(.8 * pow(far, 2.2)), light);
  float4 around = float4(glow, light * .8 * pow(far, 2.2));
  float4 c = orb.draw(at);
  // The floor under it shows its foot again, upside down and fading.
  float floorAt = orb.center.y + R + v[3], under = at.y - floorAt, depth = v[3] * 46.;
  if (under > 0. && under < depth) c = orb.draw(float2(at.x, floorAt - under - v[3])) * mix(.24, .16, light) * (1. - under / depth);
  return c + around * (1. - c.a);
}
"""
