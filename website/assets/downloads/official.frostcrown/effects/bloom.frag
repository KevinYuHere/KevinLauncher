void main(){
  vec2 d=(v_uv-u_origin)*vec2(u_resolution.x/u_resolution.y,1.0);
  float angle=atan(d.y,d.x), radius=length(d);
  float spread=smoothstep(radius-.09,radius+.09,u_progress*3.7);
  float folded=abs(mod(angle+.5236,1.0472)-.5236);
  vec2 limb=radius*vec2(cos(folded),sin(folded));
  float rib=1.0-smoothstep(.001,.008,limb.y);
  float branches=1.0-smoothstep(.001,.007,abs(fract((limb.x-limb.y*.75)*13.0)-.5)/13.0);
  float vein=max(rib,branches*(1.0-smoothstep(.025,.13,limb.y)));
  vec2 cell=vec2(d.x*9.0+d.y*4.5,d.y*8.0); vec2 facet=fract(cell)-.5;
  float crack=1.0-smoothstep(.007,.04,min(abs(facet.x-facet.y),min(.5-abs(facet.x),.5-abs(facet.y))));
  vec2 bend=(floor(cell)-cell+.5)*.055*smoothstep(.38,.75,u_progress);
  vec3 refraction=texture(u_backdrop,clamp(v_uv+bend,0.0,1.0)).rgb;
  float edge=1.0-smoothstep(.0,.25,min(min(v_uv.x,1.0-v_uv.x),min(v_uv.y,1.0-v_uv.y)));
  float pulse=exp(-18.0*abs(radius-u_progress*2.5));
  float alpha=spread*(1.0-smoothstep(.58,1.0,u_progress))*(.08+.6*vein+.26*crack+.32*edge+.6*pulse);
  outColor=vec4(mix(refraction,vec3(.77,.93,1.0),.4+.5*vein),clamp(alpha,0.0,1.0)); }