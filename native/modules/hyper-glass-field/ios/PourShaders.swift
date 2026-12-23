// The workout's glass: a block cast one set at a time. The set just logged is
// molten and lights what is under it; as the rest runs down it sets, from ember
// to smoked glass, and joins the layers already there. Each movement's layers
// share a tone. Values are display-referred, as Tide's are.
let pourSource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 pourVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

struct Pour {
  float width, height;
  // The flow's own clock: it slows to nothing as the glass sets.
  float time;
  // Layers filled (whole at rest), the layers of the finished block, and the first one still molten.
  float level, total, molten;
  // 1 just poured, 0 set.
  float heat;
  float slosh;
  // The falling thread: its top and its foot, from 1 (the mouth) to 0 (the floor).
  float threadTop, threadFoot;
  float lightMode;
  // The glint that crosses the block once it has set, 0 to 1.
  float glint;
  // Seconds of light moving through the finished block, 0 while it is still being built.
  float drift;
  // How far the layers that broke a record have lit up, 0 to 1.
  float kept;
  // 1 to etch the sets still to do into the empty glass.
  float etched;
  // How far the tones step back in a small piece, so that a record is the warm thing in it.
  float quiet;
  float H;
  constant uchar *tones;
  // A program's day, whose layers come, go and light up one by one (PlanShaders). For each layer: how many
  // layers are under it, the number it was cast with, and how lit it is. Off, every layer is alike.
  constant float4 *each;
  float live;
  // How much more of the empty glass its etched sets take up.
  float clear;
  // Increase Contrast: 1 strengthens seams, boundaries, copper records and light-mode rims.
  float contrast;

  float sat(float x){return clamp(x,0.,1.);}
  float bell(float x,float s){float p=x/s;return exp(-p*p);}
  float hash(float n){return fract(sin(n*127.1+11.7)*43758.5453);}
  float hash2(float2 p){return fract(sin(dot(p,float2(127.1,311.7)))*43758.5453);}
  float noise(float2 p){
    float2 i=floor(p),f=fract(p);
    f=f*f*(3.-2.*f);
    return mix(mix(hash2(i),hash2(i+float2(1,0)),f.x),mix(hash2(i+float2(0,1)),hash2(i+float2(1,1)),f.x),f.y);
  }
  float box(float2 p,float2 b,float r){
    float2 q=abs(p)-b+r,m=max(q,0.);
    return pow(pow(m.x,2.6)+pow(m.y,2.6),1./2.6)+min(max(q.x,q.y),0.)-r;
  }
  float foot(float i){return live>0.?each[uint(clamp(i,0.,total))].x:i;}
  float cast(float i){return live>0.?each[uint(clamp(i,0.,max(0.,total-1.)))].y:i;}
  float layerHeight(){return 2.*H/max(.001,foot(total));}
  // The layer `u` layers up from the floor.
  float layerAt(float u){
    if(live<=0.)return clamp(floor(u),0.,max(0.,total-1.));
    int lo=0,hi=max(1,int(total));
    while(hi-lo>1){int mid=(lo+hi)/2; if(each[mid].x<=u)lo=mid; else hi=mid;}
    return float(lo);
  }
  // Where one layer ended before the next was poured over it. Each keeps the ripple it set with.
  float seam(float i,float x){
    if(i<=0.)return -H-1.;
    if(i>=total)return H+(i-total)*layerHeight();
    float amp=min(.15*layerHeight(),.034),m=i;
    if(live>0.){
      m=cast(i-1.)+1.;
      amp*=sat(min(foot(i)-foot(i-1.),i+1.<=total?foot(i+1.)-foot(i):1.));
    }
    float a=hash(m),b=hash(m+31.),c=hash(m+67.);
    float ripple=.74*sin(x*(1.3+1.3*a)+6.28*b)+.26*sin(x*(3.2+1.8*c)+6.28*a);
    return -H+foot(i)*layerHeight()+amp*ripple;
  }
  float surface(float x){
    float whole=floor(level+.5);
    float set=seam(max(1.,whole),x)-(-H+max(1.,whole)*layerHeight());
    float sea=.020*sin(3.1*x+time*1.9)+.012*sin(5.7*x-time*2.3+.8);
    float swell=slosh*(.105*sin(x*1.57)+.032*sin(4.4*x-3.1*time));
    float full=(1.-smoothstep(total-.6,total,level))*smoothstep(0.,.4,level);
    return -H+level*layerHeight()+full*(mix(set,sea,smoothstep(.05,.65,heat))+swell);
  }
  // Smoked glass, never paint: close tones that part one movement from the next.
  float3 tone(float k){
    uchar i=(tones[uint(clamp(k,0.,min(127.,max(0.,total-1.))))]&127)%5;
    float3 dark=i==0?float3(.40,.43,.465):i==1?float3(.235,.24,.26):i==2?float3(.46,.39,.33):i==3?float3(.29,.325,.375):float3(.37,.285,.27);
    float3 pale=i==0?float3(.735,.75,.765):i==1?float3(.60,.605,.62):i==2?float3(.80,.735,.665):i==3?float3(.655,.69,.735):float3(.755,.685,.66);
    float3 c=mix(dark,pale,lightMode)*(.92+.16*hash(cast(k)+5.));
    return mix(c,float3(dot(c,float3(1./3.))),quiet);
  }
  // A layer that broke a record is marked with the top bit of its tone.
  float record(float k){return k<0.||k>=level-.5||k>127.?0.:float(tones[uint(k)]>>7);}
  float3 ember(float h){
    float3 c=mix(float3(.09,.012,.016),float3(.43,.028,.040),smoothstep(.0,.26,h));
    c=mix(c,float3(.90,.150,.070),smoothstep(.20,.50,h));
    c=mix(c,float3(1.,.40,.120),smoothstep(.42,.70,h));
    c=mix(c,float3(1.,.70,.36),smoothstep(.68,.90,h));
    c=mix(c,float3(1.,.90,.70),smoothstep(.88,1.12,h));
    return c;
  }
  float4 draw(float2 pixel){
    float unit=width*.5*.955;
    float2 p=(pixel-float2(width,height)*.5)/unit;
    p.y=-p.y;
    H=(height*.5-width*.5*.045)/unit;
    float w=1./unit;
    float d=box(p,float2(1.,H),.50);
    if(d>w)return float4(0.);
    float2 g=normalize(float2(box(p+float2(.004,0),float2(1.,H),.50)-d,box(p+float2(0,.004),float2(1.,H),.50)-d)+1e-6);
    // The bevel: near its edges the block bends what is inside it.
    float edge=-d,bevel=1.-sat(edge/.30);
    // Seams climb a little at the walls; the floor and the top layer stay whole.
    float wall=sat((abs(p.x)-.70)/.30);
    float2 q=float2(p.x-g.x*bevel*bevel*.20,p.y-wall*wall*.050);
    float x=q.x,y=q.y,lh=layerHeight();
    float aa=max(.0014,w*.8);
    float hi=sat(contrast);

    float3 voidColor=mix(float3(.034,.036,.042),float3(.888,.886,.868),lightMode);
    float3 air=voidColor*(1.+mix(.40,-.050,lightMode)*bevel);
    air+=mix(.034,.050,lightMode)*bell(p.x+.52-.10*p.y,.20)*(1.-bevel);
    // The light that moves through the finished block, or through one waiting to be filled.
    float wake=smoothstep(0.,5.,drift);
    if(etched>0.&&total>=1.){
      float maxJ=max(0.,total-1.);
      float j=clamp(layerAt((y+H)/lh),0.,maxJ);
      if(y<seam(j,x))j=max(0.,j-1.); else if(j<maxJ&&y>seam(j+1.,x))j+=1.;
      float down=y-seam(j,x),up=seam(j+1.,x)-y;
      float m=cast(j);
      float lean=x-.12*y+.10*(hash(m+17.)-.5)+wake*(.34*sin(drift*.36)+.05*sin(drift*.53+m*1.3));
      float lit=.60*bell(lean+.44,.30)+.44*bell(lean-.62,.12)+.20;
      float3 body=tone(j);
      float ribbon=0.;
      if(clear>0.){
        float bend=x*2.1-y*.55+.42*sin(y*2.3+drift*.16+m*.8)+.30*sin(x*1.7-drift*.12+m*.5);
        ribbon=pow(.5+.5*sin(bend-drift*.36),7.)+.55*pow(.5+.5*sin(bend*1.45+drift*.27+2.1),10.);
      }
      air=mix(air,body*mix(.40+.30*clear,.96,lightMode)*(.55+.75*lit+.55*clear*ribbon),etched*mix(.58+.24*clear,.42+.20*clear,lightMode));
      // One movement gives way to the next at a brighter line.
      float maxTone=min(maxJ,127.);
      float turn=j+1.<total&&tones[uint(min(j+1.,maxTone))]%128!=tones[uint(min(j,maxTone))]%128?1.:0.;
      float back=j>0.&&tones[uint(min(j,maxTone))]%128!=tones[uint(min(j-1.,maxTone))]%128?1.:0.;
      float cut=max(j+1.<total?bell(up,.0030+aa)*mix(.30,1.,turn):0.,j>=1.?bell(down,.0030+aa)*mix(.30,1.,back):0.);
      air+=etched*mix(float3(.30,.31,.33),float3(-.20,-.20,-.19),lightMode)*cut*(.42+lit)*(1.-.6*bevel)*(1.+.75*hi);
    }
    float hot=sat(heat);
    float mid=-H,front=-H,rear=-H;
    float3 c=air;
    if(level>.0001){
      float depth=sqrt(max(0.,1.-pow(abs(x),2.6)))*.060*smoothstep(0.,.5,level)*smoothstep(total,total-.35,level);
      mid=surface(x); front=mid-depth; rear=mid+depth;
      float hotBase=seam(molten,x);
      float3 glow=ember(hot*.80);

      // Set glass, layer by layer.
      float maxK=max(0.,ceil(level)-1.);
      float k=clamp(floor((y+H)/lh),0.,maxK);
      if(y<seam(k,x))k=max(0.,k-1.); else if(k<maxK&&y>seam(k+1.,x))k+=1.;
      float under=y-seam(k,x),over=seam(k+1.,x)-y;
      if(k==0.)under=y+H;
      float at=sat(under/max(.001,under+over));
      float3 body=tone(k);
      // The studio's lights shift a little at every seam, as they do in stacked glass.
      float shift=(hash(k+17.)-.5)*.20+.03*sin(y*6.+k);
      // Once the block is finished they move through it, a little apart in each layer.
      float lx=x+shift-.12*y+wake*(.30*sin(drift*.40)+.06*sin(drift*.57+k*1.3));
      float soft=.60*bell(lx+.44,.27)+.44*bell(lx-.62,.10)+.22*bell(lx,.62);
      float3 set=body*(.30+.13*at+.84*soft);
      // Two slow ribbons cross it as well, bent by each layer.
      float bend=x*2.1-y*.55+.42*sin(y*2.3+drift*.16+k*.8)+.30*sin(x*1.7-drift*.12+k*.5);
      float ribbon=pow(.5+.5*sin(bend-drift*.36),7.)+.55*pow(.5+.5*sin(bend*1.45+drift*.27+2.1),10.);
      set+=body*wake*mix(.58,.32,lightMode)*ribbon*(.72+.28*at);
      // Each seam is a sheet seen from just above: its near edge bright, its far edge fainter.
      float sheet=sqrt(max(0.,1.-pow(abs(x),2.6)))*min(.050,.34*lh);
      float into=under/max(.0001,sheet);
      float held=step(.5,k);
      set+=body*held*(.30*(1.-smoothstep(0.,1.,into))*(.35+soft)+.16*bell(into-1.,.16)*(.4+soft));
      set+=mix(float3(.34,.35,.36),mix(float3(.24,.24,.235),float3(-.22,-.22,-.21),hi),lightMode)*bell(min(held>0.?under:9.,k+1.5<level+.5?over:9.),.0035+aa*1.15)*(.24+soft)*(1.+.70*hi);
      set-=body*(.17+.14*hi)*bell(over,.10*lh+.006)*step(k+1.5,level+.5);
      // A record keeps some of its fire: a warm vein deep in its layer, and what that throws on the glass around it.
      if(kept>0.){
        float mine=record(k),near=.50*(record(k+1.)*exp(-over/.045)+record(k-1.)*exp(-under/.045));
        float along=.62+.26*sin(x*2.2-drift*.34+k)+.12*sin(x*4.7+drift*.21);
        float vein=bell(at-.50-.10*sin(x*2.6+k+drift*.17),.30)*along*(1.-.55*x*x);
        float3 fire=mix(float3(.86,.36,.12),float3(1.,.78,.46),sat(vein*vein*1.2))*mix(float3(1.),float3(2.1,1.35,.85),quiet);
        set+=kept*fire*(mine*(.10+mix(.62,.40,lightMode)*vein)+near*mix(.34,.16,lightMode)*along)*(1.+.35*hi);
        set*=mix(float3(1.),float3(1.,.86-.10*hi,.70-.14*hi),kept*mine*lightMode);
      }
      set*=1.-mix(.40,.22,lightMode)*bevel*bevel;
      // Light from the molten layer sinks into the glass under it.
      float below=max(0.,hotBase-y);
      float spill=exp(-below/(.10+.34*hot))*smoothstep(0.,.35,hot);
      set+=glow*spill*(.20+.80*soft+.25*at)*(.45+body)*mix(1.,.55,lightMode);
      set=mix(set,set*mix(float3(1.),float3(1.02,.80,.70),lightMode),spill);
      set+=glow*.55*exp(-below/.035)*smoothstep(.05,.5,hot);

      // The molten layer: slow convection, a skin that darkens first at the walls and the top.
      float2 flow=float2(x*1.35,y*3.1)+.55*float2(noise(q*2.1+float2(0.,time*.30)),noise(q*1.9+float2(4.,-time*.26)));
      float roll=noise(flow*1.9+float2(time*.16,-time*.10))*.64+noise(flow*4.3-float2(time*.13,time*.20))*.36;
      roll=smoothstep(.22,.78,roll);
      float heart=1.-.50*bevel*bevel;
      float skin=bell(front-y,.05+.10*(1.-hot));
      float temp=hot*(heart*(.60+.50*roll)-.30*skin*(1.-hot)*roll)+.06*hot*hot;
      float3 melt=ember(sat(temp));
      melt+=float3(.24,.13,.05)*hot*smoothstep(.70,1.,roll);
      melt+=float3(1.,.62,.34)*.26*soft*hot;
      float setting=smoothstep(.0,.30,hot);
      float3 fill=y>hotBase?mix(set+ember(sat(temp))*.6*setting,melt,smoothstep(.03,.30,hot)):set;

      // Its open face, seen a little from above.
      float face=sat((y-front)/max(.0001,rear-front));
      float3 topCool=tone(maxK)*(.66+.75*bell(x+.40+.3*face,.36));
      float3 topHot=mix(ember(sat(hot*(.80+.30*roll))),float3(1.,.86,.62),.42*hot*bell(face-.55,.42));
      float3 top=mix(topCool,topHot,smoothstep(.04,.34,hot));
      // What the melt throws on the empty glass above it.
      float above=max(0.,y-rear);
      air+=glow*smoothstep(.05,.6,hot)*(.30*exp(-above/.20)+.34*bevel*bevel*exp(-above/.42));

      c=mix(air,top,smoothstep(-aa,aa,rear-y)*step(.0001,depth));
      c=mix(c,fill,smoothstep(-aa,aa,front-y));
      float lip=bell(y-front,.006+aa)*step(.0001,depth);
      c+=mix(float3(.42,.44,.46),float3(1.,.72,.42),smoothstep(.05,.4,hot))*lip*(.40+.6*soft)*(1.+.35*hi);
      c+=mix(float3(.16),float3(.60,.34,.16),smoothstep(.05,.4,hot))*bell(y-rear,.005+aa)*step(.0001,depth);
    }

    // The thread that pours it.
    if(threadTop>threadFoot){
      float lo=mix(-H,H,threadFoot),hi=mix(-H,H,threadTop);
      lo=max(lo,mid);
      float sway=.018*sin(time*2.6+p.y*2.2);
      // It spreads where it lands, and rounds off at a loose end.
      bool landed=mix(-H,H,threadFoot)<=mid+.02;
      float drop=max(0.,p.y-mid);
      float r=.034+.030*sat((p.y+H)/(2.*H))+.004*sin(p.y*11.-time*9.)+(landed?.060*exp(-drop/.030)+.022*exp(-drop/.11):0.);
      float tip=landed?1.:p.y-lo,tail=threadTop>=1.?1.:hi-p.y;
      float end=min(tip,tail);
      r*=sqrt(sat(end/.055))*(1.+.30*bell(end-.060,.05));
      if(landed){
        // A ring runs out across the open face from where it lands.
        float2 at=float2(p.x-sway,(p.y-mid)*4.2);
        float ring=length(at)-.10-.26*fract(time*1.9);
        c+=float3(1.,.74,.42)*.42*bell(ring,.030)*(1.-fract(time*1.9))*smoothstep(-aa,aa,rear-p.y)*smoothstep(-aa,aa,p.y-front);
      }
      float u=(p.x-sway)/max(.001,r);
      float inside=(1.-smoothstep(1.-w/max(.001,r),1.+w/max(.001,r),abs(u)))*(landed?smoothstep(mid-.012,mid+.016,p.y):step(front,p.y));
      float round=sqrt(max(0.,1.-u*u));
      float3 rod=mix(ember(.60),ember(1.),round)+.22*bell(u+.35,.22);
      float reach=smoothstep(-.12,.10,end);
      c+=ember(.62)*.30*bell(p.x-sway,.16)*reach*step(mid,p.y);
      c=mix(c,rod,inside*step(0.,end));
    }

    // The outside of the block: a lit rim, and the glint once it has set.
    float around=atan2(p.y/H,p.x);
    float turn=.34*wake*sin(drift*.40);
    // The angle starts again at the middle of the left side: the light there must not.
    float key=max(bell(around-2.25+turn,.55),bell(around+4.033+turn,.55))+.62*bell(around+.72+turn,.50);
    float rim=bell(edge-.014,.010+aa);
    float3 rimColor=mix(float3(mix(1.,1.-hi,lightMode)),float3(1.,.66,.44),.55*smoothstep(.1,.7,hot));
    c=mix(c,rimColor,sat(mix(.17,.10,lightMode)+.32*hi+.62*key*(1.-hi*lightMode))*rim);
    c+=rimColor*key*.16*bell(edge-.050,.020)*(1.-.6*hi*lightMode);
    c-=mix(.035,.09+.18*hi,lightMode)*bell(edge-.052,.030);
    float sweep=(p.x*.55+p.y)/(H+.55)-mix(-1.5,1.5,glint);
    c+=step(.0001,glint)*step(glint,.9999)*(float3(.34,.33,.31)*bell(sweep,.13)+float3(.30)*bell(sweep-.17,.035))*(.35+.65*smoothstep(-aa,aa,front-y));
    c+=(fract(52.982*fract(dot(pixel,float2(.06711,.00583))))-.5)*.012;
    float alpha=1.-smoothstep(-w*.55,w*.55,d);
    return float4(clamp(c,0.,1.)*alpha,alpha);
  }
  // How lit the layer under a pixel is, from -1 stepped back to 1 chosen. After `draw`, which sets H.
  float shine(float2 pixel){
    if(total<1.)return 0.;
    float unit=width*.5*.955;
    float2 p=(pixel-float2(width,height)*.5)/unit;
    p.y=-p.y;
    float wall=sat((abs(p.x)-.70)/.30),y=p.y-wall*wall*.050,soft=1.6/unit;
    float maxK=max(0.,total-1.);
    float k=clamp(layerAt((y+H)/layerHeight()),0.,maxK);
    if(y<seam(k,p.x))k=max(0.,k-1.); else if(k<maxK&&y>seam(k+1.,p.x))k+=1.;
    float z=each[uint(k)].z;
    if(k>0.)z=mix(.5*(z+each[uint(k-1.)].z),z,smoothstep(0.,soft,y-seam(k,p.x)));
    if(k+1.<total)z=mix(.5*(z+each[uint(k+1.)].z),z,smoothstep(0.,soft,seam(k+1.,p.x)-y));
    return z;
  }
};

fragment float4 pourFragment(float4 position [[position]],
                             constant float *v [[buffer(0)]],
                             constant uchar *tones [[buffer(1)]]) {
  Pour pour = {v[0],v[1],v[2],v[3],v[4],v[5],v[6],v[7],v[8],v[9],v[10],v[11],v[12],v[13],v[14],0.,1.,tones,nullptr,0.,0.,v[15]};
  return pour.draw(position.xy);
}
"""
