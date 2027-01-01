// H-2 command injection: one left-to-right data head, a flat geometric grid
// behind it, and a crisp rectangular wireframe that settles at the end.
// This is a pure overlay shader: it never samples u_backdrop, so page changes
// never take a window screenshot and no vertical line spreads up or down.
void main() {
  vec2 uv = v_uv;
  float t = clamp(u_progress, 0.0, 1.0);
  float head = mix(-0.08, 1.10, smoothstep(0.0, 0.72, t));
  float d = abs(uv.x - head);
  float beam = exp(-d * 135.0);
  float halo = exp(-d * 17.0);
  float fade = 1.0 - smoothstep(0.86, 1.0, t);

  // Flat 14 x 8 wire grid; it is revealed behind the moving command head.
  float gx = abs(fract(uv.x * 14.0 + 0.5) - 0.5);
  float gy = abs(fract(uv.y * 8.0 + 0.5) - 0.5);
  float wire = max(
    1.0 - smoothstep(0.018, 0.034, gx),
    1.0 - smoothstep(0.021, 0.039, gy)
  );
  float reveal = 1.0 - smoothstep(head - 0.02, head + 0.16, uv.x);

  // Command ticks only run along the horizontal sweep. There is no vertical
  // ray or expanding blue wave.
  float ticks = step(0.74, fract(uv.y * 52.0)) * exp(-d * 9.0);

  // Final geometric wireframe: four straight edges, no rounded corners.
  float m = 0.055;
  float insideX = step(m, uv.x) * step(uv.x, 1.0 - m);
  float insideY = step(m, uv.y) * step(uv.y, 1.0 - m);
  float lineX = 1.0 - smoothstep(0.0, 0.0028, min(abs(uv.x - m), abs(uv.x - (1.0 - m))));
  float lineY = 1.0 - smoothstep(0.0, 0.0028, min(abs(uv.y - m), abs(uv.y - (1.0 - m))));
  float frame = max(lineX * insideY, lineY * insideX) * smoothstep(0.52, 0.88, t);

  vec3 color = mix(
    u_custom_ink,
    vec3(1.0),
    clamp(beam * 0.78 + frame * 0.18 + wire * reveal * 0.14, 0.0, 1.0)
  );
  float alpha = (
    beam * 0.58 +
    halo * 0.10 +
    ticks * 0.28 +
    wire * reveal * 0.20 +
    frame * 0.48
  ) * fade;
  outColor = vec4(color, clamp(alpha, 0.0, 0.9));
}
