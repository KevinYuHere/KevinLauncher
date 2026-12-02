void main() {
  vec2 uv = v_uv;
  vec2 n = texture(u_normal, uv).rg * 2.0 - 1.0;
  vec2 offset = n * (0.014 + u_custom_refraction * 0.065);
  vec3 behind = texture(u_backdrop,clamp(uv + offset,0.0,1.0)).rgb;
  behind.r = texture(u_backdrop,clamp(uv + offset*1.12,0.0,1.0)).r;
  float face = dot(n,normalize(vec2(-0.4,0.9)));
  float distanceToEdge = min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  float ridge = min(1.0,length(fwidth(n))*2.1);
  float ray = pow(max(0.0,cos(uv.x*5.0+uv.y*2.0-u_time*0.55)),9.0);
  float glint = exp(-4.0*distance(uv,u_cursor))*pow(max(0.0,dot(normalize(vec3(n,1.0)),normalize(vec3((u_cursor-.5)*1.4,1.0)))),16.0);
  vec3 ice = mix(behind,vec3(0.73,0.91,1.0),0.18+0.22*face);
  ice += vec3(0.44,0.71,0.80)*(ridge*.40+ray*.13+glint*.45);
  ice += vec3(.46,.69,.8)*(1.0-smoothstep(0.0,.025,distanceToEdge))*(.22+u_custom_frost*.4);
  outColor=vec4(ice,0.94);
}