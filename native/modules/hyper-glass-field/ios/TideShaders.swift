// The same orthographic projection, studio lights and pigment as the Afterglow study.
// Values are display-referred, so the drawable uses unorm without a second gamma pass.
let tideSource = """
#include <metal_stdlib>
using namespace metal;
vertex float4 tideVertex(uint i [[vertex_id]]) {
  return float4(i == 1 ? 3. : -1., i == 2 ? 3. : -1., 0., 1.);
}

struct Tide {
  float sizePx, time, progress, height, surge, rock, seal, pulse, lightMode, age;
  texture2d<float> glyph;


  float sat(float x){return clamp(x,0.,1.);}
  float sq(float x){return x*x;}
  float bell(float x,float spread){float p=x/spread;return exp(-p*p);}
  float roundedTop(float a,float b,float k){
    return max(a,b)+.25*sq(max(k-abs(a-b),0.))/max(.0001,k);
  }
  float wave(float x,float z,float t,float gain){
      float bend=mix(.78,1.12,smoothstep(.16,.97,progress));
      t*=.88;
      float sea=.053*sin(3.55*x+t*1.44-1.52*z)+.024*sin(6.05*x-1.79*t+2.03*z+.8);
      float rush=surge*(.081*cos(4.91*x+3.37*t-z*2.41)+.032*sin(7.7*x-2.82*t+z));
      return height+gain*((sea+rush)*bend+.19*rock*sin(x*1.62)-.066*z+.011*z*z);
  }
  float3 reliefAt(float2 p){
    constexpr sampler linearFilter(coord::normalized, address::clamp_to_edge, filter::linear);
    float4 s=glyph.sample(linearFilter,p+.5);
    return float3(dot(s.rg,float2(65280.,255.))/262144.-.125,(s.ba-.5)*2.);
  }
  // The last wave rolls under the surface and the same light travels through the letter.
  float3 finishGlass(float3 base,float2 p,float t,float w){
    float x=p.x,y=p.y,r=length(p);
    float side=1.-sqrt(max(.0,1.-r*r));
    float a=atan2(y,x+.00001);
    float bend=.081*sin(4.1*x+2.8*y+t*1.13)+.055*sin(6.53*y-1.7*x-.78*t);
    float sheen=.30*sin(.71*t+.63)+.13*cos(1.17*t);
    float arc=r-.724+.101*sin(2.*a+.72*t+y)+.061*cos(3.*a-1.17*t)+.47*bend;
    float foot=smoothstep(-.4,.96,-y-.34*x)*smoothstep(.32,.65,r);
    float wavelet=y+.19*x+.045*sin(5.*x-.92*t)+.133*sin(3.11*x+1.23*t);
    float ribbon=wavelet+.55-.23*x*x+.139*sin(x*4.5+.87*t);
    float field=y+.41*x+sheen-.19+1.33*bend;
    float3 c=base;
    c*=1.-.24*bell(field-.16,.40)-.093*smoothstep(.53,.99,r);
    c+=float3(.081,.058,.035)*bell(field+.41,.17);
    c+=float3(.116,.084,.042)*bell(arc,.057)*foot;
    c+=float3(.229,.136,.065)*bell(arc+.024,.009+w)*foot*(.5+.46*sin(3.41*x+.94*t));
    c+=float3(.14,.104,.061)*(bell(ribbon,.127)+.4*bell(ribbon+.043,.023+w))*foot;
    float edge=1.-r;
    float spec=bell(a-2.21-.27*sin(.61*t),.28)+.52*bell(a+.67+.32*cos(.97*t),.51);
    c+=float3(.48,.366,.259)*spec*(bell(edge-.024,.008+w)+.37*bell(edge-.068,.046));
    c+=float3(.22,.112,.064)*bell(edge-.089,.012+w)*bell(a+.94-sin(t*.57)*.53,.58);
    c+=float3(.095,.051,.023)*bell(edge-.137,.10)*bell(a-1.82,.94);
    // A single capillary ripple at the instant of contact. At rest only reflected light moves.
    float impact=sin(3.14159265*sat(age/1.14));
    float circle=r-(.094+1.01*age-.16*age*age)-.018*sin(2.5*x+5.*y-3.*age);
    c+=(float3(.15,.10,.05)*bell(circle,.040+.025*sat(age))-.079*bell(circle+.064,.081))*impact;
    if(max(abs(x),abs(y))>.48)return c;
    float stage=1.-smoothstep(1.23,2.74,age);
    if(stage<=0.)return c;
    float born=smoothstep(.015,.79,age);
    float molten=(1.-born)+(1.-stage)*.76;
    float2 uv=p;
    uv+=molten*float2(.024*sin(14.*y+2.7*t)+.012*cos(6.*x-3.*t),.018*sin(x*15.+4.8*t));
    uv.y+=.038*(1.-born);
    uv.x+=.0017*sin(6.*y+1.7*t);
    float3 mark=reliefAt(uv);
    float aa=max(.0011,.71*w);
    float dist=mark.x-.0025-min(.004,.23*w);
    float2 g=mark.yz;
    float interior=1.-smoothstep(-aa,aa,dist);
    float keyPos=2.24+.41*sin(.84*t);
    float2 key=float2(cos(keyPos),sin(keyPos));
    float tilt=dot(g,key);
    float axis=uv.y-.39*uv.x+.042*sin(9.*uv.x+1.56*t);
    float streak=axis-.321*sin(t*.88+.26);
    float caustic=bell(streak,.067)+.52*bell(streak+.151,.025);
    float topLight=sat(.47+.53*tilt);
    float3 outColor=c;
    {
      // A passing reflection resolves the letter and then returns to the surrounding liquid.
      float local=age+.43*x-.66*y+.34*bend;
      float lightIn=smoothstep(.041,.45,local)*(1.-smoothstep(1.24,2.38,local));
      float sparkle=bell(local-.47,.16)+.78*bell(local-1.68,.16);
      float dissolve=bell(local-1.9,.31);
      outColor+=float3(.48,.25,.083)*bell(dist,.046+.049*dissolve)*lightIn;
      outColor+=float3(.76,.49,.34)*bell(dist+.003,.007+aa+.012*dissolve)*lightIn*(.42+.42*topLight+.49*sparkle);
      outColor+=float3(.48,.31,.15)*interior*lightIn*(.63+sparkle+.34*caustic);
      outColor+=float3(.19,.093,.032)*bell(dist,.079)*sparkle;
    }
    return mix(c,outColor,stage*(1.-smoothstep(.426,.473,max(abs(x),abs(y)))));
  }
  float3 material(float2 p,float z,float t,float w,float front,float peak,float gain){
    float x=p.x,y=p.y,r=length(p);
    float edge=1.-r,delta=front-y;
    float aa=max(.001,w*.72);
    float a=atan2(y,x+.000001);
    float d=sat(delta/max(.045,height+1.));
    float q=smoothstep(.04,.98,progress);
    float face=sat(-delta/max(.0001,peak-front));
    float flash=sin(pulse*3.14159265)*step(.0001,seal);
    float ice=bell(edge-.015,.01+aa);
    float glint=bell(a-2.04,.41)+.78*bell(a+.64,.32);
    float curve=sin(x*3.42+y*1.78+t*.61)*.12+.057*sin(y*5.09-x*4.4-t*.75);
    float eta=.075*sin(5.*x+t*1.41+y*1.7)+.037*cos(7.64*x-.8*t-3.2*y);
    float3 voidColor=mix(float3(.039,.042,.05),float3(.867,.867,.846),lightMode);
    float3 air=voidColor+(.039+.033*y+.023*sin(2.6*x))*r*r;
    air+=.07*bell(.8*y-.5*x-.83,.17)*r;
    air+=.09*bell(edge-.011,.009+w);
    air-=float3(.052)*bell(edge-.046,.034);
    float shine=bell(x-.58*sin(t*.77),.31);
    float waterline=bell(delta,.006+aa)*gain;
    float high=bell(peak-y,.004+aa)*gain;
    float3 fill=float3(0.),top=float3(0.),lip=float3(0.),accent=float3(1.);
    float kick=surge*.32+rock;
    float3 silver,metalFace;
    float specular;
    float warmth=smoothstep(.16,.91,progress);
    {
      // Rolling, distorted reflections of a black studio and two strip lights.
      float nearface=exp(-4.5*abs(delta))*gain;
      float rise=.18*sin(t*.75+y*3.3+x*1.44)+.105*cos(x*4.1-y*1.88-t*.54);
      float path=y-.39*x+.14*x*x+rise+.06*sin(5.*y+1.94*x+.51*t)+.30*eta;
      path+=.17*kick*cos(2.7*x+2.1*y);
      path+=.20*nearface*sin(4.1*x+.69*t);
      float twist=1.-z;
      path=path*(1.06-.53*twist)+.47*twist*sin(a*2.-.76+curve+.2*t)+.37*twist*twist;
      float sweep=bell(path-2.86*pulse+1.33,.21)*flash;
      float m=.085+.43*bell(path+.17,.43)+.53*bell(path+.095,.15);
      m+=.39*bell(path+.17,.041);
      m-=.44*bell(path-.103,.13)+.26*bell(path+.37,.075);
      m+=.65*bell(path-.42,.24)+.28*bell(path-.33,.076);
      m+=.64*bell(path+.675,.17)+.21*bell(path+.53,.025);
      m+=.66*bell(path-.83,.068);
      m+=.32*bell(path+.99,.07);
      m+=.18*bell(path+.42,.014+w);
      float banding=bell(edge-.135-.066*curve-.077*eta,.033);
      m=mix(m,.055+.78*(.5+.5*sin(9.*a-2.*t+4.*y+curve)),.51*banding);
      m=mix(m,.07+.89*(.5+.5*cos(6.*a-.2*t+1.8*sin(5.*a))),.82*smoothstep(.88,.99,r));
      m+=.58*bell(edge-.044,.012+w)*(.5+.45*cos(a*4.));
      m+=.27*seal*(.7+z)*(1.-sat(m))+.54*sweep;
      m*=.78+.21*q;
      fill=mix(float3(.039,.046,.057),mix(float3(.75,.825,.876),float3(.986,.976,.968),q),sat(m));
      fill+=.06*smoothstep(.64,.99,m);
      fill=mix(fill,float3(.063),.48*gain*bell(delta-.032-.17*eta,.025));
      fill+=.50*bell(delta-.05-.2*eta,.011+aa)*gain*(.2+.8*shine);
      top=float3(.085+.74*bell(face-.29+.29*x+eta,.291)+.33*bell(face-.77+.11*x,.074));
      top+=.24*sin(6.*x-1.5*t+face*1.92);
      silver=clamp(fill,0.,1.);
      metalFace=clamp(top,0.,1.);
      specular=sat(m);
      air+=(1.-warmth)*.043*bell(y-peak,.1);
    }
    {
      // Backlit red pigment. The glow travels in from the lower left.
      float u=x+.24*y-.10*sin(1.05*t+.79*y);
      float v=y+.39*x+.16*sin(.96*t+.86*x)+.12*kick;
      float bright=bell(u+.35,.88)*bell(v+.6,.84);
      float scatter=bell(v+.58-.81*curve-.40*eta,.24);
      float shadow=bell(u-.44-.25*curve,.58)*bell(v-.41,.77);
      float3 wine=float3(.247,.012,.055);
      float3 red=mix(float3(.75,.046,.146),float3(.96,.232,.111),q);
      float3 fire=mix(float3(1.,.31,.255),float3(1.,.568,.30),q);
      fill=mix(wine,red,sat(.54+.68*bright+.21*z-.50*shadow+.16*sin(v*5.+curve*4.)));
      fill=mix(fill,fire,scatter*(.43+.34*bright)+.11*seal);
      float streak=edge-.225-.095*sin(a*2.+.82*t+1.3*y)-.038*sin(x*5.9+y*4.6-t*.38)-.021*surge;
      float heat=smoothstep(-.48,.91,-y-.42*x);
      fill+=float3(.28,.20,.10)*bell(streak,.057+.018*z)*heat;
      fill+=float3(.38,.17,.09)*bell(streak-.046,.012+w)*heat;
      float ribbon=delta-.101-.031*sin(3.6*x+t*1.4)-.35*eta;
      fill*=1.-.35*bell(ribbon,.098)*gain;
      fill+=float3(.46,.225,.204)*gain*bell(ribbon-.048,.033)*(.7+.29*sin(3.*x+.55*t));
      fill=mix(fill,float3(.215,.003,.013),.59*smoothstep(.86,.991,r));
      fill+=float3(.42,.12,.056)*bell(edge-.041,.022+w);
      fill+=float3(.31,.28,.119)*bell(edge-.063,.008+w)*heat;
      fill=mix(fill,float3(.822,.122,.080),.54*seal*z);
      fill+=float3(.28,.199,.103)*flash*bell(y-.32*x-2.6*pulse+1.3,.36);
      air+=float3(.39,.038,.028)*warmth*gain*exp(-abs(peak-y)*8.)*(.41+.56*z);
      top=mix(float3(.49,.019,.046),float3(1.,.51,.317),sat(.28+.69*shine+.27*sin(5.*x+face*3.+1.27*t)));
      top+=float3(.29,.43,.32)*bell(face-.68+.18*x+.54*eta,.103);
      // The red reflection travels through the troughs before replacing the silver highlights.
      float paint=(progress-.136)*1.135;
      float place=.106*sin(2.4*x+2.3*y+eta*4.+.53*t)+.058*x+.106*(.45-d);
      float threshold=.125+.612*specular+place;
      float tint=smoothstep(threshold-.145,threshold+.16,paint);
      tint*=smoothstep(.18,.382,progress);
      float reflection=smoothstep(.24,.82,progress);
      float glossy=smoothstep(.53,.99,progress);
      float part=smoothstep(.70,.99,progress);
      float3 ruby=mix(float3(.33,.006,.018),float3(1.,.084,.025),smoothstep(.0,.61,specular));
      ruby=mix(ruby,float3(1.,.52,.22),smoothstep(.58,.992,specular));
      ruby+=float3(.15,.24,.16)*bell(paint-threshold-.11,.08)*reflection;
      float3 enamel=mix(ruby,fill,.13+.87*glossy);
      float3 glintColor=float3(1.07,.932,.834);
      float3 champagne=silver*mix(float3(1.),glintColor,smoothstep(.36,.70,progress));
      float3 mixedMetal=mix(champagne,enamel,tint);
      float line=bell(paint-threshold+.074,.058)*reflection*(1.-part);
      mixedMetal+=float3(.32,.076,.015)*line;
      mixedMetal+=float3(.16,.018,.004)*smoothstep(.18,.34,progress)*bell(paint-threshold-.015,.093);
      fill=mix(mixedMetal,fill,part);
      float surfaceTint=smoothstep(.31,.91,progress+.102*(.5-metalFace.g)+.034*x);
      top=mix(metalFace,top,surfaceTint)+float3(.18,.038,.017)*sin(surfaceTint*3.14159);
      lip=mix(float3(.88,.93,1.),float3(1.,.57,.379),smoothstep(.36,.94,progress));
      accent=mix(float3(1.),float3(1.,.51,.35),warmth);
    }
    float3 c=mix(air,top,smoothstep(-aa,aa,peak-y));
    c=mix(c,fill,smoothstep(-aa,aa,delta));
    c+=lip*(waterline*(.22+.49*shine)+high*.56);
    {
      c=mix(c,accent,(.144+.64*glint)*ice);
      c+=accent*glint*.25*bell(edge-.036,.007+w*.5);
      c+=.14*glint*bell(edge-.071,.047);
    }
    if(seal>.0001)c=mix(c,finishGlass(c,p,t,w),seal);
    return c;
  }
  float4 draw(float2 pixel){
   const float radius=.955;
   float2 p=(pixel*2./sizePx-1.)/radius;
   p.y=-p.y;
   float t=time,w=2./(sizePx*radius);
   float r=length(p);
   float x=p.x,y=p.y;
   if(r>1.+w) return float4(0.);
   float z=sqrt(max(0.,1.-r*r));
   float shrink=sqrt(max(.0,1.-sq(height)));
   float gain=smoothstep(.0,.40,shrink)*(1.-.5*sq(abs(height)));
   float depth=sqrt(max(.0,1.-x*x-height*height));
   float front=wave(x,depth,t,gain);
   float rear=wave(x,-depth,t,gain);
   float meniscus=.028*exp(-max(.0,1.-height*height-x*x)*19.)*gain;
   front+=meniscus; rear+=meniscus;
   float soft=.084*gain*smoothstep(.0,.48,depth);
   float peak=roundedTop(rear,front,soft);
   float crest=wave(x,.035,t,gain)+meniscus;
   peak=roundedTop(crest,peak,soft*.68);
     float3 rgb=material(p,z,t,w,front,peak,gain);
     float grain=fract(52.982*fract(dot(pixel,float2(.06711,.00583))))-.5;
     rgb+=grain*(.011+.008*progress);
     float alpha=1.-smoothstep(1.-w*.52,1.+w*.52,r);
     return float4(clamp(rgb,0.,1.)*alpha,alpha);
  }
};

fragment float4 tideFragment(float4 position [[position]],
                             constant float *v [[buffer(0)]],
                             texture2d<float> glyph [[texture(0)]]) {
  Tide tide = {v[0],v[1],v[2],v[3],v[4],v[5],v[6],v[7],v[8],v[9],glyph};
  return tide.draw(position.xy);
}
"""
