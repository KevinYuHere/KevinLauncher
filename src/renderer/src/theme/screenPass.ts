import type { ScreenPass } from '@shared/themePack'

// Only these host-owned programs can sample a captured launcher frame.
const optics = `
float lightAt(vec2 p){return dot(texture(u_backdrop,p).rgb,vec3(.2126,.7152,.0722));}
float hash(vec2 c){return fract(sin(dot(c,vec2(127.1,311.7)))*43758.5453);}
// Crisp high-density mutating hex/binary glyph cell
float digit(vec2 v,float t){
  vec2 uv=v*vec2(104.,60.);
  uv.y+=t*(14.+16.*hash(vec2(floor(uv.x),3.)));
  vec2 cell=floor(uv);
  vec2 p=abs(fract(uv)-.5);
  float roll=hash(cell+floor(t*13.));
  float barV=(1.-smoothstep(.04,.09,p.x))*(1.-smoothstep(.30,.36,p.y));
  float ring=(1.-smoothstep(.045,.10,abs(max(p.x/.26,p.y/.34)-.82)));
  float dotM=(1.-smoothstep(.08,.16,length(p)))*step(.82,roll);
  return max(mix(ring,barV,step(.46,roll)),dotM)*(0.45+0.55*hash(cell+vec2(5.,9.)));
}
vec3 livePage(vec2 p){return texture(u_backdrop,clamp(p,0.,1.)).rgb;}
vec3 accentCore(){return u_brand;}
vec3 accentGlow(){
  vec3 shifted=vec3(u_brand.r*.52+u_brand.g*.42+.18,u_brand.g*.62+u_brand.b*.35+.20,u_brand.b*.72+u_brand.r*.22+.22);
  return clamp(mix(u_brand,shifted,.68),0.,1.);
}
vec3 accentHyper(){return mix(u_brand,vec3(1.),.78);}
`

export const screenPassShaders: Record<ScreenPass, string> = {
  // H-2 零日频谱: Sobel glowing wireframe world + dual-lane cascading cipher waterfall
  sobel:
    optics +
    `void main(){
    vec2 uv=v_uv, px=1./vec2(textureSize(u_backdrop,0)); float t=u_progress;
    float tl=lightAt(uv+vec2(-px.x,px.y)),tr=lightAt(uv+px),bl=lightAt(uv-px),br=lightAt(uv+vec2(px.x,-px.y));
    float gx=tr+br-tl-bl+2.*(lightAt(uv+vec2(px.x,0))-lightAt(uv-vec2(px.x,0)));
    float gy=tl+tr-bl-br+2.*(lightAt(uv+vec2(0,px.y))-lightAt(uv-vec2(0,px.y)));
    float edge=smoothstep(.04,.58,length(vec2(gx,gy)));
    float dist=abs(uv.y-u_origin.y);
    float head=t*1.35;
    float sweep=1.-smoothstep(head-.018,head+.022,dist);
    vec3 wireTint=mix(accentCore(),accentGlow(),edge)*edge;
    vec3 lines=accentCore()*.045+wireTint*1.25+accentHyper()*pow(edge,3.)*.35;
    float row=hash(vec2(floor(uv.x*92.),5.))*.15;
    float front=1.08-1.65*smoothstep(.16,.92,t)+row;
    float lanes=exp(-6.*abs(uv.x-.28-.06*sin(uv.y*5.5+t*2.)))+exp(-7.*abs(uv.x-.74+.05*sin(uv.y*6.-t*2.)));
    float cascade=digit(uv,t)*lanes*exp(-3.6*abs(uv.y-front))*smoothstep(.12,.32,t);
    float beam=exp(-160.*abs(dist-head));
    vec3 color=mix(livePage(uv),lines,sweep)+accentHyper()*(.52*beam+cascade*.9)+accentGlow()*exp(-28.*abs(dist-head))*.22;
    outColor=vec4(color,(1.-smoothstep(.76,1.,t))*(1.-smoothstep(front+.08,front+.34,uv.y)*smoothstep(.30,.88,t)));
  }`,

  // H-1 深蓝协议: 3D data ribbon wrap + matrix slice collapse to a hyper-bright laser horizon
  siphon:
    optics +
    `void main(){
    vec2 uv=v_uv; float t=u_progress, s=smoothstep(.18,.64,t), collapse=smoothstep(.56,.96,t);
    vec2 center=mix(u_origin,vec2(.5),smoothstep(.10,.54,t));
    vec2 p=(uv-center)/vec2(1.-.94*collapse,max(.004,1.-collapse))+center;
    float row=floor(p.y*36.);
    p.x+=(hash(vec2(row,7.))-.5)*s*.14;
    float inside=step(0.,min(min(p.x,p.y),min(1.-p.x,1.-p.y)));
    float waveA=abs(uv.y-center.y-.18*sin(uv.x*6.4+t*7.5)*(1.-collapse));
    float waveB=abs(uv.y-center.y+.14*sin(uv.x*7.8-t*6.2)*(1.-collapse));
    float ribbon=(exp(-120.*waveA)+.75*exp(-140.*waveB))*smoothstep(0.,.16,t);
    float ribbonVolume=(exp(-18.*waveA)+.65*exp(-22.*waveB))*smoothstep(.04,.24,t)*(1.-collapse)*.22;
    float stream=digit(p,t)*s*(.18+.62*exp(-14.*min(waveA,waveB)));
    float core=exp(-360.*abs(uv.y-center.y))*exp(-abs(uv.x-center.x)*(2.+46.*collapse))*collapse;
    vec3 pageCol=livePage(p)*(1.-.62*s);
    vec3 col=pageCol+mix(accentCore(),accentGlow(),.5)*(ribbonVolume+ribbon*.85)+accentHyper()*(stream*.65+core*1.15);
    outColor=vec4(col,max(inside,max(ribbon,core))*(1.-smoothstep(.90,1.,t)));
  }`,

  // Signal Deck full-screen binary rain: fixed slow columns flood from the top
  // to the bottom. It deliberately ignores u_backdrop (no screenshot content is
  // displayed), so the same code also remains valid for a future capture-free
  // call site.
  rain:
    optics +
    `void main(){
    vec2 uv=v_uv; float t=clamp(u_progress,0.,1.);
    vec2 grid=vec2(uv.x*72.,uv.y*26.);
    vec2 cell=floor(grid); vec2 f=fract(grid)-.5;
    float rnd=fract(sin(dot(cell,vec2(12.9898,78.233)))*43758.5453);
    float lane=fract(cell.y/26.-u_time*(.10+.05*rnd)+rnd);
    float glyph=step(abs(f.x),.13)*step(abs(f.y),.22)*step(.28,rnd);
    float tail=smoothstep(0.,1.,lane);
    // uv.y=1 is the top: the fill surface travels from the top edge (1) to the
    // bottom edge (0), so the screen is flooded downward.
    float surface=1.02-1.12*smoothstep(0.,.88,t);
    float covered=smoothstep(surface-.02,surface+.02,uv.y);
    float head=exp(-abs(uv.y-surface)*120.);
    vec3 ink=mix(u_brand,vec3(.94),.14);
    vec3 light=mix(ink,vec3(1.),.56);
    float rain=glyph*covered*(.16+.84*tail);
    float veil=covered*.14;
    float fade=1.-smoothstep(.90,1.,t);
    vec3 color=mix(ink,light,clamp(.18+.82*tail*covered,0.,1.));
    color+=light*head*.45;
    float alpha=(rain*.78+veil+head*.46)*fade;
    outColor=vec4(color,clamp(alpha,0.,.92));
  }`,

  // H-3 黑冰侵入: Prismatic diagonal fissure + braided ribbons + singularity pull
  prism:
    optics +
    `void main(){
    vec2 uv=v_uv; float t=u_progress, open=smoothstep(.03,.42,t), pull=smoothstep(.46,1.,t);
    vec2 d=uv-u_origin; vec2 n=normalize(vec2(-.55,1.)); float seam=dot(d,n);
    float band=hash(vec2(floor((uv.y+.32*uv.x)*42.),11.))-.5;
    vec2 q=uv+n*sign(seam)*open*(.024+.082*pull)+vec2(.048*band*open,0);
    vec2 c=q-.5; float a=pull*1.85*exp(-1.7*length(c));
    q=.5+mat2(cos(a),-sin(a),sin(a),cos(a))*c/(1.-.88*pull);
    float gap=abs(seam)-open*(.008+.026*pull);
    vec3 page=vec3(
      livePage(q-n*.004*open).r,
      livePage(q).g,
      livePage(q+n*.005*open).b
    );
    float ridgeA=exp(-140.*abs(gap));
    float ridgeB=.55*exp(-155.*abs(seam+.085*sin(uv.x*7.2+t*8.5)));
    float rain=digit(q,t)*open*exp(-11.*abs(seam));
    vec3 color=page*(.96-.46*pull)+accentGlow()*(ridgeA*open*.9+ridgeB*open)+accentHyper()*(rain*.85+ridgeA*pull*.55);
    float inside=step(0.,min(min(q.x,q.y),min(1.-q.x,1.-q.y)));
    outColor=vec4(color,max(inside*smoothstep(-.002,.002,gap),min(1.,(ridgeA+ridgeB)*open))*(1.-smoothstep(.82,1.,t)));
  }`
}
