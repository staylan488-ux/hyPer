// The lifter in "How to do it", drawn live. First the figure is put where the rep
// has it, which way each point faces is found, and how much of each lamp reaches
// it; then graphite is lit by the four lamps the Blender scenes use, at their
// true sizes and strengths, turning with the camera like a piece on a turntable.
// The weight is drawn over that as smoked glass with a warm body inside. All of
// it is linear light, put on the page last.
let liftSource = """
#include <metal_stdlib>
using namespace metal;

constant int LAMPS=4;
struct Shape { uint vertices, fixes, opens, unused; };

static float3 turned(float4 q,float3 p){return p+2.*cross(q.xyz,cross(q.xyz,p)+q.w*p);}
static float4 times(float4 a,float4 b){return float4(a.w*b.xyz+b.w*a.xyz+cross(a.xyz,b.xyz),a.w*b.w-dot(a.xyz,b.xyz));}

// Where every point is at this moment, and how open it is to the room.
kernel void liftPose(uint v [[thread_position_in_grid]],
                     constant Shape& shape [[buffer(0)]],
                     device const packed_float3* rest [[buffer(1)]],
                     device const uchar4* joints [[buffer(2)]],
                     device const uchar4* weights [[buffer(3)]],
                     device const uchar* blend [[buffer(4)]],
                     device const float4* skin [[buffer(5)]],
                     device const packed_char3* fix [[buffer(6)]],
                     constant float* fixWeight [[buffer(7)]],
                     device const uchar* openMean [[buffer(8)]],
                     device const char* open [[buffer(9)]],
                     constant float* openWeight [[buffer(10)]],
                     device float4* out [[buffer(11)]]) {
  float3 p=float3(rest[v]);
  for(uint k=0;k<shape.fixes;k++)p+=float3(char3(fix[k*shape.vertices+v]))*(fixWeight[k]/127.);
  float shade=openMean[v]/255.;
  for(uint j=0;j<shape.opens;j++)shade+=open[j*shape.vertices+v]*(openWeight[j]/127.);
  uchar4 joint=joints[v];
  float4 weight=float4(weights[v])/255.;
  float3 to=0.;
  if(blend[v]==1){
    int lead=0;
    while(lead<3&&weight[lead]==0.)lead++;
    float4 first=skin[joint[lead]*2],real=0.,dual=0.;
    for(int i=0;i<4;i++){
      if(weight[i]==0.)continue;
      float4 q=skin[joint[i]*2];
      float3 t=skin[joint[i]*2+1].xyz;
      float w=dot(q,first)<0.?-weight[i]:weight[i];
      real+=w*q;
      dual+=w*.5*times(float4(t,0.),q);
    }
    float size=length(real);
    real/=size;
    dual/=size;
    float3 t=2.*(real.w*dual.xyz-dual.w*real.xyz+cross(real.xyz,dual.xyz));
    to=turned(real,p)+t;
  }else{
    for(int i=0;i<4;i++)if(weight[i]>0.)to+=weight[i]*(turned(skin[joint[i]*2],p)+skin[joint[i]*2+1].xyz);
  }
  out[v]=float4(to,saturate(shade));
}

// Which way it faces there, from the triangles that meet in it.
kernel void liftFace(uint v [[thread_position_in_grid]],
                     device const float4* at [[buffer(0)]],
                     device const packed_uint3* triangles [[buffer(1)]],
                     device const uint* start [[buffer(2)]],
                     device const uint* fan [[buffer(3)]],
                     device float4* out [[buffer(4)]]) {
  float3 n=0.;
  for(uint i=start[v];i<start[v+1];i++){
    uint3 t=uint3(triangles[fan[i]]);
    // By the corner's angle, so a sliver counts for no more than it shows.
    uint3 r=t.x==v?t:t.y==v?t.yzx:t.zxy;
    float3 o=at[r.x].xyz,e=at[r.y].xyz-o,f=at[r.z].xyz-o,face=cross(e,f);
    float size=length(face);
    if(size>0.)n+=face/size*atan2(size,dot(e,f));
  }
  float size=length(n);
  out[v]=float4(size>0.?n/size:float3(0,0,1),0.);
}

struct Lamp {
  // Its middle and how strong it is; half of it across, and up; which way it shines.
  float4 middle, across, up, toward;
  // Its colour, and one when it lights only the lifter and the bar.
  float4 glow;
  // How it sees the figure: from its middle, how near and how deep, and how wide it looks.
  float4x4 view;
  float4 sight;
};
struct World {
  float4x4 view;
  float4 eye;
  // The room's light, the same from everywhere; and what the figure gives back in its own creases.
  float4 room, bounce;
  // The weights, as discs: each one's middle, then its axis and radius.
  float4 weight[4], disc[4];
  // And as a stack: its middle and whether there is one, half its size, and how it is turned.
  float4 stack, stackHalf, stackTurn;
  // Where the floor is, and the colour of its shade and how strong it is.
  float4 floorBox, floorTint;
  Lamp lamps[LAMPS];
};
struct Stuff {
  // Its colour, and how rough it is.
  float4 tone;
  // How it shines face on, how much of a nap it has, one when every lamp reaches it.
  float4 shine;
};

struct Cast { float4 place [[position]]; };
vertex Cast liftCast(uint v [[vertex_id]], constant Lamp& lamp [[buffer(0)]], device const float4* at [[buffer(1)]]) {
  float4 p=lamp.view*float4(at[v].xyz,1.);
  // Kept as plain distance.
  p.z=(p.w-lamp.sight.x)/lamp.sight.y*p.w;
  return {p};
}

// How much of each lamp a point sees. The lamps are large and close, so their shadows are soft
// enough to be found point by point and carried across the triangles.
kernel void liftReach(uint v [[thread_position_in_grid]],
                      constant World& world [[buffer(0)]],
                      device const float4* at [[buffer(1)]],
                      device const float4* face [[buffer(2)]],
                      device float4* out [[buffer(3)]],
                      device const uint* under [[buffer(4)]],
                      depth2d_array<float> seen [[texture(0)]]) {
  constexpr sampler near(filter::nearest,address::clamp_to_edge);
  constexpr int count=20,steps=6;
  float4 reach=1.;
  for(int i=0;i<LAMPS;i++){
    constant Lamp& lamp=world.lamps[i];
    float3 n=face[v].xyz,p=at[v].xyz+n*.003;
    // A hem is a roll half sunk in its cloth: light that only skims the cloth does not get to its far side.
    float clear=1.;
    if(under[v]!=v){
      float3 to=lamp.middle.xyz-p;
      float wide=.5*(length(lamp.across.xyz)+length(lamp.up.xyz))/length(to);
      clear=smoothstep(-wide,wide,dot(face[under[v]].xyz,normalize(to)));
      reach[i]=clear;
    }
    // Turned from all of it.
    if(dot(n,lamp.middle.xyz-p)<-(length(lamp.across.xyz)+length(lamp.up.xyz)))continue;
    float4 clip=lamp.view*float4(p,1.);
    float far=clip.w;
    float2 middle=clip.xy/far;
    float hidden=0.;
    for(int k=0;k<count;k++){
      // A point on the lamp, and the way to it: does anything stand in it? Seen from the lamp's
      // middle, that way starts at the point and slides off as it comes nearer.
      float2 on=fract(.5+float(k+1)*float2(.7548776662,.5698402910))*2.-1.,s=on*lamp.sight.zw;
      float blocked=0.;
      for(int j=0;j<steps;j++){
        float a=(j+.2)/steps,b=(j+1.2)/steps;
        float z=far-.002-1.4*a*a;
        float2 q=middle+s*(1./z-1./far);
        float first=lamp.sight.x+lamp.sight.y*seen.sample(near,float2(q.x*.5+.5,.5-q.y*.5),i);
        // Behind the first thing the lamp sees there is only so much of it.
        if(first<z&&first>z-max(.06,1.4*(b*b-a*a)*1.3)){blocked=1.;break;}
      }
      // Smoked glass in the way takes most of it.
      float3 to=lamp.middle.xyz+on.x*lamp.across.xyz+on.y*lamp.up.xyz-p;
      for(int j=0;j<4;j++){
        float4 disc=world.disc[j];
        float along=dot(to,disc.xyz),t=dot(world.weight[j].xyz-p,disc.xyz)/along;
        float3 from=p+to*t-world.weight[j].xyz;
        if(disc.w>0.&&abs(along)>1e-4&&t>0.&&t<1.&&dot(from,from)<disc.w*disc.w)blocked=max(blocked,.86);
      }
      if(world.stack.w>0.){
        float4 back=float4(-world.stackTurn.xyz,world.stackTurn.w);
        float3 o=turned(back,p-world.stack.xyz),d=turned(back,to);
        float3 a=(-world.stackHalf.xyz-o)/d,b=(world.stackHalf.xyz-o)/d,in_=min(a,b),out_=max(a,b);
        if(max(max(in_.x,in_.y),max(in_.z,0.))<min(min(out_.x,out_.y),min(out_.z,1.)))blocked=max(blocked,.86);
      }
      hidden+=blocked;
    }
    reach[i]=clear*(1.-hidden/count);
  }
  out[v]=reach;
}

// A point tucked under something, such as cloth behind its own hem, is black, and would drag the
// black out into the open: it takes after the neighbours that can be seen.
kernel void liftSpread(uint v [[thread_position_in_grid]],
                       device const float4* at [[buffer(0)]],
                       device const float4* reach [[buffer(1)]],
                       device const packed_uint3* triangles [[buffer(2)]],
                       device const uint* start [[buffer(3)]],
                       device const uint* fan [[buffer(4)]],
                       device float4* face [[buffer(5)]],
                       device float4* out [[buffer(6)]]) {
  float open=at[v].w,most=open,sum=1e-5,mean=0.;
  float4 light=0.;
  for(uint i=start[v];i<start[v+1];i++){
    uint3 t=uint3(triangles[fan[i]]);
    for(int k=0;k<3;k++){
      if(t[k]==v)continue;
      // One far along the same edge says nothing about this one.
      float3 to=at[t[k]].xyz-at[v].xyz;
      float o=at[t[k]].w*exp(-dot(to,to)*900.),w=o*o;
      most=max(most,o);
      sum+=w;
      mean+=w*at[t[k]].w;
      light+=w*reach[t[k]];
    }
  }
  float under=smoothstep(.45,.2,open/max(most,.05));
  face[v].w=mix(open,mean/sum,under);
  // And where a shadow's edge runs between two points, half of theirs, or it would show as streaks.
  out[v]=mix(reach[v],light/sum,max(under,.6));
}

// Taken where the triangle covers a pixel, never beside it: past an edge a surface has already turned
// away, and the light along it would break into dots.
struct Point {
  float4 place [[position]];
  float3 at [[centroid_perspective]];
  float3 face [[centroid_perspective]];
  // The same at the pixel's own middle, for how fast it turns from one pixel to the next.
  float3 bend;
  float open [[centroid_perspective]];
  float4 reach [[centroid_perspective]];
};
vertex Point liftVertex(uint v [[vertex_id]], constant World& world [[buffer(0)]],
                        device const float4* at [[buffer(1)]], device const float4* face [[buffer(2)]],
                        device const float4* reach [[buffer(3)]]) {
  Point out;
  out.at=at[v].xyz;
  out.open=face[v].w;
  out.face=face[v].xyz;
  out.bend=out.face;
  out.reach=reach[v];
  out.place=world.view*float4(out.at,1.);
  return out;
}

// How much of an even light a rough mirror gives back.
static float2 mirrored(float facing,float rough){
  float4 r=rough*float4(-1.,-.0275,-.572,.022)+float4(1.,.0425,1.04,-.04);
  float a=min(r.x*r.x,exp2(-9.28*facing))*r.x+r.y;
  return float2(-1.04,1.04)*a+r.zw;
}
// What a nap gives back towards the eye.
static float napped(float facing){return .07+.55*pow(1.-facing,3.);}

struct Lit { float3 matte, gloss; };
// The lamps, each a sheet of light taken in a few places.
static Lit lamped(constant World& world,float3 at,float3 n,float3 v,float rough,float shine,float4 reach,float all,int across){
  Lit lit={0.,0.};
  float a=rough*rough,a2=a*a,nv=max(1e-3,dot(n,v));
  for(int i=0;i<LAMPS;i++){
    constant Lamp& lamp=world.lamps[i];
    if(reach[i]<=0.||lamp.glow.w>all)continue;
    float matte=0.,gloss=0.;
    for(int k=0;k<across*across;k++){
      float2 s=(float2(k%across,k/across)+.5)/across*2.-1.;
      float3 to=lamp.middle.xyz+s.x*lamp.across.xyz+s.y*lamp.up.xyz-at;
      float far2=dot(to,to);
      float3 l=to/sqrt(far2);
      float nl=dot(n,l),given=-dot(l,lamp.toward.xyz);
      if(nl<=0.||given<=0.)continue;
      float light=nl*given/far2;
      matte+=light;
      float3 h=normalize(l+v);
      float nh=saturate(dot(n,h)),vh=saturate(dot(v,h)),d=nh*nh*(a2-1.)+1.;
      float share=a2/(M_PI_F*d*d)*.5/(nl*sqrt(nv*nv*(1.-a2)+a2)+nv*sqrt(nl*nl*(1.-a2)+a2));
      gloss+=light*share*(shine+(1.-shine)*pow(1.-vh,5.));
    }
    float3 glow=lamp.glow.xyz*(lamp.middle.w*reach[i]/(across*across));
    lit.matte+=glow*matte/M_PI_F;
    lit.gloss+=glow*gloss;
  }
  return lit;
}

fragment float4 liftGraphite(Point in [[stage_in]], bool front [[front_facing]], constant World& world [[buffer(0)]], constant Stuff& stuff [[buffer(1)]]) {
  float3 n=normalize(in.face)*(front?1.:-1.),v=normalize(world.eye.xyz-in.at);
  // The last pixel of a round edge shows all of the turn in it, not only its very end: on a rod or a
  // cable that is most of the way to the eye, and the lamp behind would draw it as a hard white line.
  float facing=dot(n,v),turn=dot(normalize(in.bend),v),least=max(.02,.67*sqrt(min(fwidth(turn*abs(turn)),.6)));
  if(facing<least)n=normalize(n+v*(least-facing));
  facing=saturate(dot(n,v));
  // Seen from behind it is the inside of a sleeve or a leg, where no lamp comes and hardly any of the room.
  float rough=stuff.tone.w,shine=stuff.shine.x,open=front?in.open:in.open*.15;
  Lit lit=lamped(world,in.at,n,v,rough,shine,front?in.reach:float4(0.),stuff.shine.z,2);
  float2 even=mirrored(facing,rough);
  float back=shine*even.x+even.y,nap=stuff.shine.y*napped(facing);
  float3 matte=world.room.xyz*open+world.bounce.xyz*(1.-open)+lit.matte;
  float deep=saturate(pow(facing+open,exp2(-16.*rough-1.))-1.+open);
  float3 c=stuff.tone.xyz*matte*(1.-back)*(1.-nap)+lit.gloss+world.room.xyz*deep*back+nap*matte;
  // No brighter than the page can show, or a sliver of the edge light would fill its whole pixel.
  return float4(min(c,1.),1.);
}

struct Glass {
  // Its middle and how warm it is; across it, and up it, and its radius; half its size when it is a box.
  float4 middle, across, up, half_;
  // The smoke, low and high, and how much of it there is; what passes through one side of it.
  float4 low, high, clear;
  // The warmth, deep and at its hottest, and how it tints; the light its rim gathers.
  float4 deep, warm, rim;
  // How rough, how it shines face on, how dim its far side is.
  float4 kind;
  // The heights of the plate that is being drawn.
  float4 reach;
};
struct Layer { float4 light [[color(0),index(0)]]; float4 through [[color(0),index(1)]]; };
static float ease(float a,float b,float x){float t=saturate((x-a)/(b-a));return t*t*(3.-2.*t);}

fragment Layer liftGlass(Point in [[stage_in]], bool front [[front_facing]], constant World& world [[buffer(0)]], constant Glass& glass [[buffer(1)]]) {
  float3 v=normalize(world.eye.xyz-in.at),n=normalize(in.face)*(front?1.:-1.),p=in.at-glass.middle.xyz;
  float facing=saturate(dot(n,v)),f=1.-facing,h=glass.middle.w,radius=glass.up.w;
  float3 a=glass.across.xyz;
  // A disc glows through its faces and its rim, a stack from its middle through every plate.
  bool disc=radius>0.;
  float height=dot(p,glass.up.xyz)/(disc?radius:glass.half_.z);
  float out=disc?length(p-dot(p,a)*a)/radius:length(float2(dot(p,a)/glass.half_.x,height)),flat_=disc?dot(n,a):1.;
  float3 smoke=mix(glass.low.xyz,glass.high.xyz,ease(-1.,.8,height));
  float core=pow(ease(.98,.02,out),1.35)*(1.-f*f),side=pow(1.-f,2.3);
  float warmth=mix(side,core,flat_*flat_),q=saturate(warmth*h*glass.warm.w);
  float3 tone=glass.low.w*mix(smoke,mix(glass.deep.xyz,glass.warm.xyz,pow(warmth,1.5)),q);
  float rough=glass.kind.x,shine=glass.kind.y;
  // Lamps reach the far side through the near one.
  float4 reach=front?in.reach:float4(glass.kind.z);
  Lit lit=lamped(world,in.at,n,v,rough,shine,reach,0.,4);
  float2 even=mirrored(facing,rough);
  float back=shine*even.x+even.y;
  float3 room=world.room.xyz*(front?in.open:glass.kind.w);
  // None down the holes for the rods, or between two plates.
  float gathered=disc?1.:in.open*in.open;
  float3 c=tone*(lit.matte+room)*(1.-back)+lit.gloss+room*back+glass.rim.xyz*pow(f,3.5)*gathered;
  float solid=saturate(saturate(glass.high.w+.42*pow(f,2.2))+.12*q);
  float3 through=glass.clear.xyz*(1.-solid);
  float t=dot(through,1./3.);
  return {float4(c*solid,1.-t),float4(through,t)};
}
// The warm body inside it: light alone, over what is behind.
fragment Layer liftCore(Point in [[stage_in]], constant World& world [[buffer(0)]], constant Glass& glass [[buffer(1)]]) {
  float height=dot(in.at-glass.middle.xyz,glass.up.xyz);
  if(height<glass.reach.x||height>=glass.reach.y)discard_fragment();
  float k=pow(saturate(dot(normalize(in.face),normalize(world.eye.xyz-in.at))),2.4);
  return {float4(mix(glass.deep.xyz,glass.warm.xyz,k)*k*glass.middle.w*glass.deep.w,0.),float4(1.)};
}

// Onto the page: the floor's shade, then the figure over it.
static float3 shown(float3 x){
  x=max(x,0.);
  return select(1.055*pow(x,1./2.4)-.055,12.92*x,x<.0031308);
}
// Eight bits band on a long soft slope.
static float grain(float2 at){return (fract(52.9829189*fract(dot(at,float2(.06711056,.00583715))))-.5)/255.;}

struct Ground { float4 place [[position]]; float2 at; };
vertex Ground liftFloorVertex(uint v [[vertex_id]], constant World& world [[buffer(0)]]) {
  float2 corner=float2(v&1,v>>1);
  Ground out;
  out.at=corner;
  out.place=world.view*float4(mix(world.floorBox.xy,world.floorBox.zw,corner),0.,1.);
  return out;
}
fragment float4 liftFloor(Ground in [[stage_in]], constant World& world [[buffer(0)]], constant float* shades [[buffer(1)]],
                          constant uint& count [[buffer(2)]], constant float2& size [[buffer(3)]], texture2d_array<float> floor [[texture(0)]]) {
  constexpr sampler soft(filter::linear,address::clamp_to_edge);
  float value=floor.sample(soft,in.at,0).r;
  for(uint k=0;k<count;k++)value+=floor.sample(soft,in.at,k+1).r*shades[k];
  float2 edge=2.*min(in.place.xy/size,1.-in.place.xy/size);
  float shade=(1.-saturate(value))*smoothstep(.015,.3,min(edge.x,edge.y))*world.floorTint.w;
  if(shade>.002)shade=saturate(shade+grain(in.place.xy));
  return float4(world.floorTint.xyz*shade,shade);
}

struct Page { float4 place [[position]]; };
vertex Page liftPageVertex(uint v [[vertex_id]]) { return {float4(float2(v&1,v>>1)*4.-1.,0.,1.)}; }
fragment float4 liftPage(Page in [[stage_in]], constant float3& edge [[buffer(0)]], texture2d<float> figure [[texture(0)]]) {
  float4 c=figure.read(uint2(in.place.xy));
  if(c.a<.002)return 0.;
  c.rgb=saturate(shown(c.rgb/c.a)+grain(in.place.xy))*c.a;
  // From the nearest side, in picture heights.
  float2 at=in.place.xy*edge.xy,in_=min(at,1.-at)*float2(edge.y/edge.x,1.);
  return c*mix(1.,smoothstep(0.,.075,min(in_.x,in_.y)),edge.z);
}
"""
