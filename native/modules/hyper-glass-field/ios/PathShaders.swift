// The run you are about to do, as a path of glass running off into the distance: whole for a long
// run, cut into stones for splits, each as long as its split. Starting sends heat along it.
// It is drawn in depth, so the bends, the gaps and the light on it are where they would be. As the
// run starts it opens out to every edge of the screen and begins to pass under you.
let pathSource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 pathVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

// Half its width, half its thickness, how round its edges are, and how high the eye is over it.
constant float WIDE = .52, THICK = .105, ROUND = .085, EYE = 1.5;

struct Path {
  // Points to a pixel; then in points: the middle, the horizon, how near things look, and where it dims underfoot.
  float point, middle, horizon, focal, feet;
  float time, light, contrast;
  // How long a stone is, how far the cuts have run, how far it is hot, and how hot.
  float stone, cuts, front, hot;
  // How far you have gone along it, how far it has opened out to fill the screen, and how much of it shows past `feet`.
  float gone, filled, low;

  float sat(float x){return clamp(x,0.,1.);}
  float bell(float x,float s){float p=x/s;return exp(-p*p);}
  float hash(float2 p){return fract(sin(dot(p,float2(127.1,311.7)))*43758.5453);}
  float noise(float2 p){
    float2 i=floor(p),f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+float2(1,0)),f.x),mix(hash(i+float2(0,1)),hash(i+float2(1,1)),f.x),f.y);
  }

  // Where it runs: how far to the side and how high it is, this far ahead. runPath.ts has the same bends.
  float side(float z){return smoothstep(1.2,6.5,z)*z*(.235*sin(z*.235-1.02)+.05*sin(z*.46+.6));}
  float rise(float z){return smoothstep(2.5,11.,z)*(.16*sin(z*.42+.4)+.0275*z);}

  float open(float at){return smoothstep(0.,1.,(cuts-at)/1.6);}
  // The stone this far from where you started: its middle, half its length, and how far its ends have been cut.
  float3 stoneAt(float z){
    float first=1.75,i=floor((z-first)/stone),a=first+i*stone,b=a+stone,gap=.105;
    float near=open(a),far=open(b);
    float lo=a+gap*near-.5*(1.-smoothstep(0.,.35,near)),hi=b-gap*far+.5*(1.-smoothstep(0.,.35,far));
    return float3((lo+hi)*.5,(hi-lo)*.5,min(near,far));
  }
  // How far this place on the ground is from the edge of the glass; under 0 is inside it.
  float plan(float x,float z,float3 s){
    float corner=min(.40,s.y*.92)*s.z;
    float2 d=abs(float2(x,z-s.x))-float2(WIDE,s.y)+corner;
    return min(max(d.x,d.y),0.)+length(max(d,0.))-corner;
  }
  float map(float3 p){
    float w=p.z+gone;
    float3 s=stoneAt(w);
    float x=p.x-side(p.z),along=(w-s.x)/s.y;
    float dome=(1.-min(1.,x*x/(WIDE*WIDE)))*mix(1.,1.-min(1.,along*along),s.z*.55);
    float2 e=float2(plan(x,w,s)+ROUND,abs(p.y-rise(p.z))-THICK*(.62+.48*dome)+ROUND*.55);
    return min(max(e.x,e.y),0.)+length(max(e,0.))-ROUND*.55;
  }
  float3 normal(float3 p){
    float2 e=float2(1.,-1.)*.0012*max(1.,p.z*.4);
    return normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));
  }

  // Long soft lights overhead that wander, and a pale horizon, for the glass to show.
  float studio(float3 p,float3 r){
    float up=max(.05,r.y);
    float2 at=float2(p.x-side(p.z)*.55,p.z)+r.xz*(2.4/up);
    float sway=.55*sin(time*.36)+.18*sin(time*.53+1.);
    float lamps=.95*bell(at.x+1.15-sway,.55)+.60*bell(at.x-1.35-sway*.7,.24)+.16*bell(at.x-.1,1.7);
    lamps*=.62+.38*sin(at.y*.55-time*.30);
    return lamps*smoothstep(0.,.18,r.y)+.42*bell(r.y-.06,.11);
  }
  float ember(float z,float2 s){
    float behind=front-z;
    if(hot<=0.||behind<=0.)return 0.;
    float roil=.80+.20*sin(s.x*4.6+s.y*2.1+time*.7)*sin(s.y*3.4-s.x*2.7-time*.9);
    return hot*smoothstep(0.,.55+.10*z,behind)*mix(.62,1.,exp(-behind*.24))*roil;
  }
  float3 fire(float h){h=sat(h);return float3(.30+.70*min(1.,h*1.15),.05+.40*h*h,.02+.14*h*h*h);}

  // What is behind it: the haze it stands in, and what the glass throws on the ground.
  float4 ground(float2 at,float down,float fade){
    float2 h=(at-float2(middle+8.,mix(horizon,feet,.55)))/(float2(270.,260.)*(1.+filled))*(420./focal);
    float haze=pow(max(0.,1.-length(h)),2.2);
    float4 c=light>.5?float4(float3(.75*haze),.75*haze):float4(float3(.42,.50,.62)*.13*haze,0.);
    // In the dark a little light hangs over the far end, for it to be lost in.
    if(light<.5){
      float2 far=(at-float2(middle+focal*.12,horizon+focal*.05))/(focal*float2(.50,.30));
      c.rgb+=float3(.42,.52,.66)*.10*exp(-dot(far,far))*(1.-filled);
    }
    // Once it fills the screen its heat lights the air over it too, so the glow has no top.
    if(filled*hot>0.){
      float2 air=(at-float2(middle,horizon+focal*.12))/(focal*float2(.72,at.y<horizon+focal*.12?.42:.60));
      float glow=filled*hot*smoothstep(3.,16.,front)*exp(-dot(air,air));
      if(light>.5)c=float4(float3(.95,.52,.30)*glow*.34+c.rgb*(1.-glow*.34),glow*.34+c.a*(1.-glow*.34));
      else c.rgb+=float3(.40,.105,.035)*glow*.50;
    }
    if(down<.03)return c;
    float z=(EYE+THICK+.02)/down;
    if(z>13.+8.*filled)return c;
    float x=(at.x-middle)/focal*z-side(z),dim=(1.-smoothstep(6.+6.*filled,13.+8.*filled,z))*fade;
    if(abs(x)>WIDE+1.4||dim<=0.)return c;
    // Between two stones, both of them light it.
    float w=z+gone;
    float3 s=stoneAt(w);
    float near=max(0.,min(plan(x,w,s),plan(x,w,stoneAt(w+(w>s.x?stone:-stone)))));
    // Light spreads, so on the ground the heat has no edge.
    float h1=front>z-1.2?hot*smoothstep(-1.2,1.4+.2*z,front-z)*.85:0.,spill=exp(-near*5.5)*dim;
    if(light>.5){
      float warm=h1*.55*spill,cover=.17*spill*(1.-.5*h1)*.6+warm*.6;
      return float4(float3(.95,.42,.16)*warm+c.rgb*(1.-cover),cover+c.a*(1.-cover));
    }
    c.rgb+=float3(.16,.21,.28)*.34*spill+fire(h1)*h1*.62*exp(-near*3.)*dim;
    return c;
  }

  float4 draw(float2 pixel){
    float2 at=pixel*point;
    float down=(at.y-horizon)/focal,across=(at.x-middle)/focal;
    float fade=mix(1.,low,smoothstep(feet-250.*focal/420.,feet+10.,at.y));
    float4 behind=ground(at,down,fade);
    if(down<.03||fade<=0.)return behind;
    // Where the line of sight comes in over the glass and where it leaves under it: only between them is there any.
    // It lies flat for the first stretch and climbs slowly after it.
    float top=EYE-THICK*1.1;
    float2 z=float2(max((top-.16)/(down+.0275),min(2.5,top/down)),(EYE+THICK*1.1)/down)*float2(.985,1.015);
    if(z.x>21.)return behind;
    // The longer it is in reach, the further the path can bend meanwhile.
    float2 off=across*z-float2(side(z.x),side(z.y));
    float room=WIDE+.02+.45*max(0.,z.y-z.x-.4);
    if(min(off.x,off.y)>room||max(off.x,off.y)<-room)return behind;

    float3 way=float3(across,-down,1.);
    float reach=length(way),t=z.x,d=1.;
    float3 p=float3(0.);
    bool hit=false;
    for(int i=0;i<64;i++){
      p=float3(0.,EYE,0.)+way*t;
      d=map(p);
      if(d<.0009*t){hit=true;break;}
      t+=d*.8/reach;
      if(t>z.y)break;
    }
    if(!hit)return behind;

    float3 look=way/reach,n=normal(p),r=reflect(look,n);
    float3 deep=mix(float3(.070,.095,.125),float3(.50,.56,.62),light),body=mix(float3(.262,.310,.368),float3(.74,.775,.81),light);
    float x=p.x-side(p.z),edge=abs(x)/WIDE;
    float fresnel=.035+.965*pow(1.-sat(dot(n,-look)),4.2);
    // Inside, light bends down through it across sheets that run the way you do.
    float3 bent=refract(look,n,1./1.45),in=p+bent*(THICK*1.1/max(.18,-bent.y));
    float2 inside=float2((in.x-side(in.z))/WIDE,in.z+gone);
    float fine=t/focal*1.3;
    float wave=inside.x*1.55+.34*sin(inside.y*.85+time*.22)+.20*sin(inside.y*1.9-time*.17+1.3)+.40*noise(float2(inside.x*1.4,inside.y*.6+time*.04));
    float ribbon=pow(.5+.5*sin(wave*2.3-time*.24),6.)+.55*pow(.5+.5*sin(wave*3.7+time*.19+2.),9.);
    float thick=smoothstep(-.9,.9,n.y),core=1.-smoothstep(0.,.95,edge);
    float3 c=mix(deep,body,mix(.10+.30*thick+.16*edge*edge*edge,.30+.42*thick,light)-.10*core*(1.-light));
    c+=body*mix(.95,.16,light)*ribbon*(.55+.45*thick);
    c+=mix(float3(.40,.455,.52),float3(.10),light)*bell(edge-.90,.075)*thick*(.55+.45*sin(inside.y*.7-time*.35));
    float seam=bell(abs(fract(wave*1.05)-.5),.016+fine*1.6);
    c+=mix(float3(.40,.47,.55),float3(-.16,-.15,-.13),light)*seam*.34*(.35+ribbon)*(1.-smoothstep(5.,14.,p.z));
    float lamp=studio(p,r);
    c+=mix(float3(.86,.90,.95),float3(.42),light)*lamp*(fresnel*1.15+.14);
    // Its far wall gathers light, and its rounded rim catches it.
    c+=body*mix(.55,.05,light)*bell(n.y-.45,.22);
    c*=1.-mix(.45,.26,light)*bell(n.y-.12,.20);
    // Now and then a light sets off along it.
    float glint=bell(p.z-(fract(time*.115)*30.-1.),.45+.12*p.z)*smoothstep(.5,2.5,p.z);
    c+=mix(float3(.42,.50,.60),float3(.13),light)*glint*(.30+.55*fresnel+.5*seam);
    // The heat of a run, from your feet on.
    float h=ember(p.z,inside);
    if(h>0.){
      float seen=dot(c,float3(1./3.));
      float3 lava=fire(h*(.80+.35*ribbon))*(mix(.62,.86,light)+1.25*seen*mix(1.,.35,light));
      c*=mix(float3(1.),mix(float3(1.45,.80,.52),float3(1.16,.84,.70),light),sat(h*1.6));
      c=mix(c,float3(.95,.45,.27)*(.55+.62*seen),light*sat(h*1.7)*.78);
      c=mix(c,lava+lamp*fresnel*float3(1.,.72,.5)*.6,sat(h*1.15));
      c+=float3(1.,.62,.32)*seam*h*.22;
    }
    c=mix(c,mix(float3(.95),float3(.18),light),contrast*.75*bell(plan(x,p.z+gone,stoneAt(p.z+gone))+.02,.016+fine));
    c+=(hash(pixel)-.5)*.010;
    if(light<.5)c*=mix(.55,1.,exp(-p.z*.045));
    // Far off it dissolves into the haze before it could come to an end.
    float a=(1.-smoothstep(mix(8.,12.,filled),mix(18.,21.,filled),p.z))*fade;
    return float4(clamp(c,0.,1.)*a+behind.rgb*(1.-a),a+behind.a*(1.-a));
  }
};

fragment float4 pathFragment(float4 position [[position]], constant float *u [[buffer(0)]]) {
  Path path={u[0],u[1],u[2],u[3],u[4],u[5],u[6],u[7],u[8],u[9],u[10],u[11],u[12],u[13],u[14]};
  // A wide soft glow would show its steps in 8 bits.
  return path.draw(position.xy)+(path.hash(position.xy+.5)-.5)/255.;
}
"""
