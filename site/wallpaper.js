// The wallpaper behind the first screen: blue folds of silk that drift so slowly that one notices it only after a while.
// Every frame is calculated on the graphics chip, small and soft, and stretched. A still picture of it (wall.jpg, made by
// scripts/walls.mjs) lies underneath: for the first moment, for browsers without WebGL and for those who asked for less motion.

const FRAGMENT = `
precision highp float;
uniform vec2 size;
uniform float time, light, calm;
float grain(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){
  vec2 uv=gl_FragCoord.xy/size;
  float wide=clamp(size.x/size.y,.62,2.2);
  vec2 p=vec2((uv.x-1.)*wide,uv.y-.5);           // measured from the right edge, where the app sits
  float t=time;
  p+=.09*vec2(sin(p.y*2.1+t*.5),cos(p.x*1.8-t*.4));
  // Behind the words it stays quiet. calm: how much, 1 on a phone, where the words lie over all of it.
  float here=mix(smoothstep(.10,.80,uv.x+(uv.y-.5)*.25),.55,calm);
  float far=.5+.5*sin(p.x*1.3-p.y*1.7+t*.3);
  vec3 night=mix(vec3(.012,.024,.066),vec3(.020,.052,.150),far);
  vec3 day=mix(vec3(.960,.975,1.),vec3(.905,.942,1.),far);
  // Six thin sheets, one behind the other. Each has a crisp edge that catches the light and fades away behind it.
  for(int i=0;i<6;i++){
    float n=float(i);
    float bend=.20*sin(p.y*(1.7+n*.23)+t*(.42+n*.05)+n*1.9)+.07*sin(p.y*(4.1-n*.3)-t*(.55-n*.04)+n*2.7);
    float d=p.x+p.y*(.62-n*.05)+1.16-n*.235+bend+.05*sin(t*.33+n*2.3);
    float soft=.016+.05*(.5+.5*sin(p.y*2.3+n*1.7+t*.4)); // the edge is not equally sharp everywhere
    float inside=smoothstep(-soft,soft,d);
    float body=inside*exp(-max(d,0.)*(2.3+n*.25));
    float rim=inside*exp(-max(d,0.)*15.)*(.35+.65*sin(p.y*1.9+n*2.1+t*.37)*sin(p.y*1.9+n*2.1+t*.37));
    float k=n/5.;
    vec3 blue=mix(vec3(.030,.110,.420),vec3(.060,.330,.900),.5+.5*sin(n*2.4+t*.21+p.y*1.2));
    blue=mix(blue,vec3(.200,.170,.780),.35*(.5+.5*cos(n*1.7+t*.17)));
    night=mix(night,blue,body*here*(.38+.18*k));
    night+=here*rim*mix(vec3(.080,.250,.600),vec3(.200,.480,.760),k)*.50;
    vec3 pale=mix(vec3(.480,.700,1.),vec3(.660,.720,1.),.5+.5*cos(n*1.7+t*.17));
    day=mix(day,pale,body*here*(.46+.16*k));
    day=mix(day,vec3(1.),here*rim*.75);
  }
  vec3 c=mix(night,day,light);
  gl_FragColor=vec4(c+(grain(gl_FragCoord.xy)-.5)/160.,1.); // the grain hides the steps between dark blues
}`;
const PACE = 0.2; // a wave takes more than a minute
const FRAME = 1000 / 31; // every second frame of a 60 Hz screen
const SIZES = [0.6, 0.4, 0.28]; // pixels per CSS pixel; smaller when the device cannot keep up
const FADE = 700;
export const START = 12; // where the still picture was taken

/** Draws one frame: draw(time, light 0..1, calm 0..1). null without WebGL. */
export function createPainter(canvas) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); // the only attribute there is
  const at = Object.fromEntries(['size', 'time', 'light', 'calm'].map((name) => [name, gl.getUniformLocation(program, name)]));
  return (time, light, calm) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(at.size, canvas.width, canvas.height);
    gl.uniform1f(at.time, time);
    gl.uniform1f(at.light, light);
    gl.uniform1f(at.calm, calm);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

/** canvas: lies over the still picture and becomes visible with its first frame. isLight(): which mode the page is in. */
export function createWallpaper(canvas, isLight) {
  const draw = createPainter(canvas);
  if (!draw) return;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let seen = false;
  let lost = false;
  let level = 0; // of SIZES
  let time = START;
  let light = isLight() ? 1 : 0;
  let last = 0; // when the last frame was drawn
  let late = 0;
  let handle = 0;

  function fit() {
    const { clientWidth: w, clientHeight: h } = canvas;
    const scale = Math.min(SIZES[level], 1100 / w);
    const [width, height] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  }
  function frame(now) {
    handle = requestAnimationFrame(frame);
    const passed = now - last;
    if (passed < FRAME - 4) return;
    last = now;
    const step = Math.min(passed, 100);
    // Three times in a row far too late, several times over: draw less, and in the end stop. The page is more important.
    late = passed > 60 && passed < 1000 ? late + 1 : Math.max(0, late - 0.25);
    if (late > 8) {
      late = 0;
      level += 1;
      if (level >= SIZES.length) { level = SIZES.length - 1; stop(); lost = true; return; }
      fit();
    }
    time += (step / 1000) * PACE;
    const to = isLight() ? 1 : 0;
    light += Math.sign(to - light) * Math.min(Math.abs(to - light), step / FADE);
    draw(time, light, canvas.clientWidth < 821 ? 1 : 0);
    canvas.classList.add('on');
  }
  function stop() { cancelAnimationFrame(handle); handle = 0; }
  function update() {
    const wanted = seen && !document.hidden && !still.matches && !lost;
    if (still.matches || lost) canvas.classList.remove('on'); // the still picture knows both modes by itself
    if (wanted && !handle) { last = performance.now(); late = 0; handle = requestAnimationFrame(frame); } else if (!wanted && handle) stop();
  }
  fit();
  new ResizeObserver(fit).observe(canvas);
  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; update(); }).observe(canvas);
  document.addEventListener('visibilitychange', update);
  still.addEventListener('change', update);
  canvas.addEventListener('webglcontextlost', () => { lost = true; stop(); update(); });
}
