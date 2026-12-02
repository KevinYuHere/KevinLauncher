void main() {
  vec2 uv = v_uv;
  vec2 n = texture(u_normal, uv).rg * 2.0 - 1.0;
  vec2 offset = n * (0.014 + u_custom_refraction * 0.065);
  vec3 behind = texture(u_backdrop,clamp(uv + offset,0.0,1.0)).rgb;
  behind.r = texture(u_backdrop,clamp(uv + offset*1.12,0.0,1.0)).r;
  float face = dot(n,normalize(vec2(-0.46,0.88)));
  float ridge = smoothstep(.69,.96,texture(u_normal,uv).b);
  float depth = clamp(length(n)*1.5,0.0,1.0);
  float ray = pow(max(0.0,cos(uv.x*5.0+uv.y*2.0-u_time*0.55)),12.0);
  vec3 halfLight = normalize(vec3((u_cursor-.5)*2.0,1.2));
  float glint = exp(-3.2*distance(uv,u_cursor))*pow(max(0.0,dot(normalize(vec3(n,1.0)),halfLight)),22.0);
  vec3 ice = mix(behind,vec3(.64,.85,.95),.24+.17*depth);
  ice += vec3(.18,.28,.32)*face + vec3(.5,.77,.86)*(ridge*.38+ray*.14+glint*.31);
  ice += vec3(.16,.18,.31)*max(0.0,n.x)*depth;
  vec2 crystal = (uv-vec2(.27,.66))*vec2(2.5,1.0);
  float spark=exp(-180.0*length(crystal))* (.5+.35*sin(u_time*.8));
  ice += vec3(.67,.87,1.0)*spark*(.3+u_custom_frost);
  outColor=vec4(ice,0.94);
}