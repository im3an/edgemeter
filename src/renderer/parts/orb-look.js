// What an orb looks like: a matte dark ball in the colour of its project, and in it a soft light that slowly flows in folds, like silk behind
// frosted glass. No hard edges, no white, no glow around it, so that it sits beside the rings and cards as one of them.
// One small program for the graphics chip, run for every point; nothing of it is a picture.
//
// turn: how far the light has flowed (1 = once around); px: points across; color: the project; tint, share: the colour of the state
// and how much of it is in the light; spread: how far the light is drawn out; fill: how much of the ball it fills; light: how
// bright it is; size; beat: -1..1, the breath; sink: how far the light has sunk to the bottom (an error).
export const BALL = 0.94; // radius of the ball in the picture; the rest is room for a clean edge

export const SHADER = `
precision highp float;
varying vec2 uv;
uniform float turn, px, share, spread, fill, light, size, beat, sink;
uniform vec3 color, tint;
const float TAU = 6.2831853;

void main() {
  vec2 p = uv / (.94 * size);
  float R = length(p);
  float edge = 2.4 / px / size;
  float inside = 1. - smoothstep(1. - edge, 1. + edge * .3, R);
  if (inside <= 0.) { gl_FragColor = vec4(0.); return; }

  float a = TAU * turn;
  // What is inside bends with the ball: near the edge it is drawn along it.
  float z = sqrt(max(1. - R * R, 0.));
  vec2 q = p * (1. + .45 * (1. - z));

  // Silk: a plain run of light, folded twice into itself. Every part comes back to where it was after one turn.
  vec2 w = q;
  w += spread * .42 * vec2(sin(q.y * 1.9 + a), cos(q.x * 1.7 - a + .6));
  w += spread * .26 * vec2(sin(w.y * 2.9 - a * 2. + 1.3), sin(w.x * 2.5 + a + 2.1));
  float fold = .5 + .5 * sin(w.x * 1.7 + w.y * 2.3 + .5 * sin(a));
  float sheen = .5 + .5 * sin(w.x * 3.1 - w.y * 1.5 + a + fold * 1.9);

  // The light lies in the middle and leaves the edge dark; how far it reaches is its state.
  vec2 at = vec2(.12 * spread * sin(a), -.5 * sink + .1 * spread * cos(a));
  float body = smoothstep(1.5, 0., length(q - at) / (.62 + .75 * fill * (1. + .1 * beat)));
  float v = body * mix(1., .34 + .5 * fold + .3 * sheen * fold, clamp(spread * 1.25, 0., 1.));
  v = max(v * light * (1. + .09 * beat), 0.);

  vec3 glow = mix(color, tint, share);
  vec3 ground = color * (.12 + .1 * z);
  // From the dark ground over the deep colour to the full one, and where the silk catches the light a little paler. Never white.
  vec3 c = mix(ground, glow * .52, smoothstep(0., .42, v));
  c = mix(c, glow, smoothstep(.3, .82, v));
  c = mix(c, mix(glow, vec3(1.), .36), .85 * smoothstep(.7, 1.5, v));
  // The curve of the ball: light from above, darker below and at the edge.
  c *= (.72 + .28 * smoothstep(-1.1, .6, p.y)) * (.74 + .26 * smoothstep(0., .5, z));
  c += mix(glow, vec3(1.), .3) * .16 * pow(1. - z, 3.) * smoothstep(.1, 1., p.y);
  // A trace of noise, or dark colours would show steps.
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) - .5) / 255.;
  gl_FragColor = vec4(clamp(c, 0., 1.) * inside, inside);
}`;
