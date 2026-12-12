import * as THREE from 'three';
import { createNebula } from './nebula';
import { createPlanetSystem } from './planet-system';

// Public imagery credits and original source links are in /images/orbit-credits.txt.
// Orthographic ray/sphere intersections keep the horizon smooth even up close.
// Surface maps are sampled in display space, with lighting applied before the
// final atmospheric glow. Distances in the scene are in units of viewport height.
const orbitShader = /* glsl */ `
  uniform sampler2D skyMap, landMap, lightMap, weatherMap, lunarMap, elevationMap;
  uniform vec3 earth, moon, lightDir;
  uniform vec2 viewport, starOffset, sun, streak;
  uniform float time, turn, tilt, scroll, glare, streakAlpha, passage, blend;
  varying vec2 vUv;
  const float PI = 3.141592653589793;

  mat2 spin(float angle) {
    float s = sin(angle), c = cos(angle);
    return mat2(c,s,-s,c);
  }
  vec2 globeUV(vec3 normal, float longitude) {
    return vec2(atan(normal.x, normal.z) / (2. * PI) + longitude,
                asin(clamp(normal.y,-1.,1.)) / PI + .5);
  }
  vec3 sphereNormal(vec2 p) {
    return normalize(vec3(p,sqrt(max(.000001, 1. - dot(p,p)))));
  }

  vec3 lunarSurface(vec2 p) {
    vec3 n = sphereNormal(p);
    n.xy = spin(-.28) * n.xy;
    vec2 uv = globeUV(n, .51 + scroll*.07);
    vec2 texel = vec2(1./768.,1./384.);
    float h = texture2D(elevationMap,uv).r;
    vec2 slope = vec2(h-texture2D(elevationMap,uv+vec2(texel.x,0.)).r,
                      h-texture2D(elevationMap,uv+vec2(0.,texel.y)).r);
    vec3 l = normalize(vec3(-.85,.38,-.36 + .37*sin(scroll*6.28)));
    vec3 bumped = normalize(n + vec3(slope*.95,0.));
    float incidence = max(dot(l,bumped),0.);
    float brightness = incidence / max(.05,incidence + n.z);
    vec3 regolith = texture2D(lunarMap,uv).rgb;
    regolith = max(vec3(.04), (regolith - .4)*1.52+.42);
    return regolith * (vec3(.045,.082,.135) + vec3(1.2,1.22,1.25)*sqrt(brightness))
          + vec3(.006,.012,.025);
  }

  vec3 terrestrialSurface(vec2 p, float distToSun) {
    vec3 n = sphereNormal(p);
    vec3 local = n;
    local.xy = spin(tilt) * local.xy;
    local.yz = spin(.54) * local.yz;
    vec2 uv = globeUV(local, turn);
    vec2 cloudUV = uv - vec2(time*.00062 + .015,0.);
    float incidence = dot(n,lightDir);
    float daylight = smoothstep(-.11,.16,incidence);
    float diffuse = sqrt(max(0.,incidence));
    float horizon = 1.-n.z;
    float edge = pow(horizon,3.);
    vec3 mapColor = texture2D(landMap,uv).rgb;
    float sea = smoothstep(.006,.063,mapColor.b - max(mapColor.r,mapColor.g));
    vec3 ocean = vec3(.012,.092,.19) + mapColor*vec3(.2,.63,.82);
    vec3 terrain = mix(mapColor*.81+vec3(.022,.046,.084),ocean,sea);
    vec3 halfVector = normalize(lightDir + vec3(0.,0.,1.));
    float spec = pow(max(dot(n,halfVector),0.),95.)*sea;
    float clouds = texture2D(weatherMap,cloudUV).r;
    float detail = texture2D(weatherMap,cloudUV*vec2(7.,.62)+vec2(0.,.19)).r;
    clouds *= .85+.68*detail;
    float shadow = texture2D(weatherMap,cloudUV + vec2(-.0006,.0016)).r;
    float coverage = smoothstep(.07,.93,clouds);
    vec3 surface = terrain*(1.-shadow*.62)+vec3(.78,.9,1.)*spec*.66;
    vec3 waterVapor = vec3(.88,.93,1.)*(.61+.48*clouds);
    surface = mix(surface,waterVapor,coverage);
    vec3 dusk = mix(vec3(1.,.58,.36),vec3(1.),smoothstep(.0,.2,incidence));
    vec3 day = surface*(.17+diffuse*.91)*dusk;
    vec3 night = vec3(.003,.011,.028)+terrain*vec3(.04,.074,.13)
               + coverage*vec3(.028,.05,.094);
    float cities = texture2D(lightMap,uv).r;
    night += vec3(1.,.61,.25) * (1.-.63*coverage) * pow(cities,.72)*1.45;
    vec3 color = mix(night,day,daylight);
    float scatter = (.15+.85*daylight);
    color = mix(color, vec3(.06,.35,.76), .54*horizon*horizon*scatter);
    color += vec3(.09,.36,.65)*edge*scatter;
    color += vec3(.72,.82,.94)*pow(horizon,14.)*scatter;
    color += vec3(.62,.33,.13)*exp(-distToSun*13.)*glare*(.19+.5*horizon);
    return color;
  }

  vec3 meteor(vec2 p) {
    vec2 d = spin(.45) * (p-streak);
    float tail = smoothstep(-.2,.0,d.x) * (1.-smoothstep(0.,.0025,d.x));
    float head = exp(-length(d)*290.);
    return streakAlpha * (vec3(.54,.82,1.)*tail*exp(-abs(d.y)*850.)
                      + vec3(.8,.9,1.)*head);
  }

  void main() {
    vec2 p = vUv * vec2(viewport.x/viewport.y,1.);
    // The outer scene is already in the framebuffer. Once we leave Earth,
    // only apply the reading scrim and occasional streak over that scene.
    vec3 tint = vec3(.006,.014,.032);
    float shade = .62+.065*(1.-smoothstep(.05,.7,vUv.x))-.12*smoothstep(.85,1.,vUv.x);
    if (blend >= 1.) {
      if(streakAlpha>0.) tint += meteor(p)*.88;
      gl_FragColor = vec4(tint,shade);
      return;
    }
    vec2 q = (p-earth.xy)/earth.z;
    vec2 lunar = (p-moon.xy)/moon.z;
    float limb = (length(q)-1.)*earth.z;
    float lunarLimb = (length(lunar)-1.)*moon.z;
    float pixel = 1./viewport.y;
    vec2 delta = p-sun;
    float d = length(delta);
    vec3 color = vec3(0.);
    if (limb > -pixel) {
      vec2 skyUV = (p-vec2(viewport.x/viewport.y,1.)*.5) /
                   max(1., viewport.x/(1.6*viewport.y)) * vec2(.54,.86) + .5 + starOffset;
      color = texture2D(skyMap,skyUV).rgb;
      if(streakAlpha>0.) color += meteor(p);
      if(lunarLimb < pixel) {
        color = mix(lunarSurface(lunar),color,smoothstep(-pixel,pixel,lunarLimb));
      }
      float height = max(0.,limb)/earth.z;
      float light = smoothstep(-.29,.41,dot(normalize(q),lightDir.xy));
      color += (.13+.87*light) * (
                vec3(.021,.127,.32)*exp(-height*17.) +
                vec3(.08,.42,.87)*exp(-height*105.) +
                vec3(.57,.71,1.)*exp(-height*470.));
    }
    if (limb < pixel) {
      color = mix(terrestrialSurface(q,d), color, smoothstep(-pixel,pixel,limb));
    }
    // Warm diffraction at the limb, fading as the sun slips behind Earth.
    if (glare>.001 && d<.72) {
      float core = 1.-smoothstep(.005,.009,d);
      float glow = exp(-d*7.)*.22 + exp(-d*30.)*.53 + exp(-d*104.)*1.18;
      float ray = exp(-abs(delta.y)*370.-abs(delta.x)*11.);
      float angle = atan(delta.y,delta.x);
      float spokes = pow(abs(cos(6.*angle+.38)),28.)*exp(-d*38.);
      color += glare * (vec3(1.,.54,.2)*(glow+ray*.57+spokes*.28)
              + vec3(1.,.93,.83)*(core+exp(-d*68.)*.7));
    }
    float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584))));
    float underCopy = (1.-smoothstep(.22,.67,vUv.x))*smoothstep(.08,.42,vUv.y);
    float veil = mix(.98-.55*underCopy,.39,passage);
    gl_FragColor = vec4(mix(color*veil,tint,blend)+(grain-.5)/255.,mix(1.,shade,blend));
  }
`;

// A small, seeded layer gives the brightest stars soft cores and independent
// scintillation. The much denser field and dust lanes are baked into the sky map.
function makeStars(uniforms: Record<string, THREE.IUniform>) {
  let seed = 20261211;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const points = new Float32Array(430 * 3);
  for (let i = 0; i < points.length; i += 3) {
    points[i] = random() * 2.2 - 1.1;
    points[i + 1] = random() * 2.2 - 1.1;
    points[i + 2] = random();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    vertexShader: `
      uniform vec2 viewport, starOffset;
      uniform vec3 moon, earth;
      uniform float time, passage, blend;
      varying float mag, intensity;
      void main() {
        vec2 clip = position.xy - starOffset*1.38;
        vec2 p = (.5*clip+.5)*vec2(viewport.x/viewport.y,1.);
        float visible = step(earth.z,length(p-earth.xy))*step(moon.z,length(p-moon.xy));
        mag = pow(position.z,7.);
        intensity = visible*(.48+.44*mag+.14*sin(time*(.55+position.z)+position.x*140.));
        intensity *= (1.-blend) * (.7+.3*smoothstep(-.6,.26,clip.x));
        gl_Position = vec4(clip,0.,1.);
        gl_PointSize = (4.+mag*16.)*clamp(viewport.y/880.,.8,1.7);
      }
    `,
    fragmentShader: `
      varying float mag, intensity;
      void main() {
        vec2 d = abs(gl_PointCoord-.5)*2.;
        float radius = length(d);
        float light = exp(-radius*6.)*.53 + exp(-dot(d,d)*(20.+mag*95.));
        light += mag*mag*.27*exp(-min(d.x,d.y)*72.-radius*3.);
        gl_FragColor = vec4(mix(vec3(.57,.78,1.),vec3(1.,.82,.56),step(.73,mag)),light*intensity);
      }
    `,
  });
  return new THREE.Points(geometry, material);
}

// Use a single WebGL context for the near-Earth view and the full Saturn orbit.
// The camera looks across the ring plane, then climbs to reveal the ring shadows.
function outerOrbit(renderer: THREE.WebGLRenderer, compact: boolean) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 225);
  const center = new THREE.Vector3(compact ? 6.25 : 8, compact ? 3.4 : 5.55, -18.2);
  const sun = new THREE.Vector3(-0.56, 0.31, 0.76).normalize();
  let seed = 20261210;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const nebula = createNebula(scene, renderer, compact, center, random, sun);
  const planets = createPlanetSystem(scene, renderer, compact, sun);
  return {
    resize(width: number, height: number) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      nebula.resize(width, height);
    },
    render(turn: number, time: number, pointer: THREE.Vector2) {
      const phase = turn * Math.PI * 2;
      const bearing = phase - 0.69 + pointer.x * 0.052;
      const elevation = 0.18 + 0.36 * Math.sin(phase * 1.65 - 0.5) + pointer.y * 0.045;
      const radius = 17.8 + 4.7 * Math.cos(phase * 2 + 0.7);
      const reach = radius * Math.cos(elevation);
      camera.position
        .set(reach * Math.sin(bearing), radius * Math.sin(elevation), reach * Math.cos(bearing))
        .add(center);
      camera.lookAt(center);
      // Keep the bright planetary disk mostly toward the sides of the copy.
      camera.rotateY(Math.atan(Math.min(0.55, camera.aspect * 0.28) * Math.cos(phase - 0.57)));
      camera.rotateX(-0.17 * Math.cos(phase * 2 - 1.2));
      camera.updateMatrixWorld();
      planets.update(camera, time);
      nebula.render(camera);
      renderer.render(scene, camera);
    },
    invalidate: nebula.invalidate,
    dispose() {
      nebula.dispose();
      planets.disposeTextures();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of materials) material.dispose();
        }
      });
    },
  };
}

export async function initSpaceScene(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('[data-space-canvas]');
  if (
    !canvas ||
    !canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'low-power' })
  ) {
    throw new Error('WebGL 2 unavailable');
  }
  const loader = new THREE.TextureLoader();
  const textures = await Promise.allSettled(
    ['sky', 'earth-day', 'earth-night', 'clouds', 'lunar', 'relief'].map((name) =>
      loader.loadAsync('/images/orbit-' + name + '.webp'),
    ),
  );
  const maps = textures.flatMap((item) => (item.status === 'fulfilled' ? [item.value] : []));
  if (maps.length !== textures.length || document.documentElement.dataset.motion === 'reduced') {
    maps.forEach((map) => map.dispose());
    throw new Error('Use the still orbit view');
  }
  for (const map of maps) map.wrapS = THREE.RepeatWrapping;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: false,
    antialias: false,
    powerPreference: 'low-power',
  });
  const scene = new THREE.Scene();
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  let outer: ReturnType<typeof outerOrbit> | undefined;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  camera.position.z = 1;
  const u = {
    skyMap: { value: maps[0] },
    landMap: { value: maps[1] },
    lightMap: { value: maps[2] },
    weatherMap: { value: maps[3] },
    lunarMap: { value: maps[4] },
    elevationMap: { value: maps[5] },
    viewport: { value: new THREE.Vector2() },
    starOffset: { value: new THREE.Vector2() },
    earth: { value: new THREE.Vector3() },
    moon: { value: new THREE.Vector3() },
    lightDir: { value: new THREE.Vector3() },
    sun: { value: new THREE.Vector2() },
    streak: { value: new THREE.Vector2() },
    streakAlpha: { value: 0 },
    time: { value: 0 },
    turn: { value: 0 },
    tilt: { value: 0 },
    scroll: { value: 0 },
    glare: { value: 0 },
    passage: { value: 0 },
    blend: { value: 0 },
  };
  const backdrop = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms: u,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      vertexShader: 'varying vec2 vUv; void main(){vUv=uv; gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: orbitShader,
    }),
  );
  const stars = makeStars(u);
  stars.renderOrder = 1;
  scene.add(backdrop, stars);

  const { lerp, clamp, smoothstep } = THREE.MathUtils;
  const pointer = new THREE.Vector2();
  const offset = new THREE.Vector2();
  let width = 1,
    height = 1,
    mobile = false,
    scale = 1;
  let target = 0,
    progress = 0,
    exit = 0,
    distance = 0;
  let last = 0,
    frame = 0,
    time = 0,
    lost = false;
  let slowFrames = 0;
  const intro = document.querySelector<HTMLElement>('.hero-deck');
  let horizon = 0.51;
  function frameHorizon() {
    // Reserve the gap below the introduction for the sunrise on narrow screens.
    // Offset measurements ignore the entrance transform on the text.
    if (width > 880) {
      horizon = 0.51;
    } else if (intro) {
      let bottom = intro.offsetHeight;
      for (let node: HTMLElement | null = intro; node; node = node.offsetParent as HTMLElement | null)
        bottom += node.offsetTop;
      horizon = 1 - Math.min(0.89, (bottom + 43) / height);
    } else {
      horizon = 1 - 115 / height;
    }
  }
  function updateScroll() {
    const range = Math.max(1, document.documentElement.scrollHeight - height);
    target = clamp(scrollY / range, 0, 1);
    exit = clamp(scrollY / height, 0, 1);
  }
  function fit() {
    const limit = mobile ? 860000 : 2350000;
    const ratio = Math.min(devicePixelRatio, 1.65, Math.sqrt(limit / (width * height))) * scale;
    renderer.setSize(Math.round(width * ratio), Math.round(height * ratio), false);
    renderer.getDrawingBufferSize(u.viewport.value);
    outer?.resize(width, height);
  }
  function resize() {
    width = Math.max(1, root.clientWidth);
    height = Math.max(1, root.clientHeight);
    mobile = width <= 820 || (navigator.hardwareConcurrency || 8) <= 4;
    root.dataset.quality = mobile ? 'mobile' : 'full';
    frameHorizon();
    fit();
    updateScroll();
  }
  function move(event: PointerEvent) {
    if (event.pointerType === 'mouse') pointer.set(event.clientX / width - 0.5, 0.5 - event.clientY / height);
  }
  function resetPointer() {
    pointer.set(0, 0);
  }

  function render(dt: number) {
    time += dt;
    const ease = 1 - Math.exp(-dt * 4.2);
    progress += (target - progress) * ease;
    distance += (exit - distance) * ease;
    offset.lerp(pointer, ease);
    const aspect = width / height;
    const portrait = width <= 880 ? 1 : 0;
    const travel = smoothstep(distance, 0, 1);
    const orbit = progress * Math.PI * 2;
    const drift = time * 0.077;
    const side = Math.cos(orbit);
    const near = lerp(clamp(0.95 * aspect, 1.02, 2.6), 1.16 * aspect, portrait);
    const r = lerp(near, (0.38 + 0.29 * side * side) * lerp(1, 0.69, portrait), travel);
    const center = 1.03 + 0.14 * portrait;
    const cx = aspect * lerp(center, 0.5 + 0.52 * side, travel) + offset.x * 0.035 + 0.016 * Math.sin(drift);
    const cy =
      lerp(horizon - near, 0.49 + 0.43 * Math.sin(orbit * 2), travel) +
      offset.y * 0.034 +
      0.012 * Math.sin(drift * 1.4);
    const sunX = lerp(0.595, 0.85, portrait) * aspect;
    const angle =
      Math.asin(clamp((sunX - aspect * center) / near, -0.82, 0.12)) +
      0.032 * Math.sin(drift * 0.82) -
      progress * 0.84;
    const sx = Math.sin(angle),
      sy = Math.cos(angle);
    const separation = 0.003 + 0.012 * Math.sin(time * 0.14) - travel * 0.11;
    u.earth.value.set(cx, cy, r);
    u.sun.value.set(cx + (r + separation) * sx, cy + (r + separation) * sy);
    u.glare.value = (1 - travel) * (0.84 + 0.15 * Math.sin(time * 0.14)) * (1 - 0.36 * portrait);
    u.lightDir.value.set(sx, sy, -1.18 + 0.82 * Math.sin(orbit)).normalize();
    u.moon.value.set(
      aspect * lerp(lerp(0.618, intro ? 0.866 : 0.18, portrait), 0.5 - 0.44 * side, travel) +
        0.015 * Math.sin(drift * 0.65) +
        offset.x * 0.018,
      lerp(portrait ? 1 - 137 / height : 0.784, 0.71 - 0.17 * Math.sin(orbit), travel) +
        0.012 * Math.sin(drift * 0.81) +
        offset.y * 0.015,
      lerp(0.066, Math.min(0.074 * aspect, 38 / height), portrait) * (1 - 0.27 * travel),
    );
    u.starOffset.value.set(
      0.033 * Math.sin(orbit) + 0.016 * Math.sin(drift * 0.42) - offset.x * 0.009,
      0.046 * progress + 0.009 * Math.sin(drift * 0.58) - offset.y * 0.009,
    );
    u.turn.value = 0.246 - time * 0.0034 - progress * 0.94;
    u.tilt.value = -0.32 + orbit * 0.56;
    u.time.value = time;
    u.scroll.value = progress;
    u.passage.value = smoothstep(distance, 0, portrait ? 0.33 : 0.66);
    u.blend.value = smoothstep(distance, 0.22, 0.96);

    // One brief, tapered streak per pass, with different entry points.
    const cycle = (time + 6.6) / 10.7;
    const age = (cycle - Math.floor(cycle)) * 10.7;
    u.streakAlpha.value = age < 1.4 ? 0.81 * Math.sin((age * Math.PI) / 1.4) : 0;
    const start = Math.sin(Math.floor(cycle) * 47.19) * 0.3 + 0.39;
    u.streak.value.set(aspect * start + age * 0.43, 0.97 - age * 0.208);
    if (!outer && exit > 0.01) {
      outer = outerOrbit(renderer, mobile);
      outer.resize(width, height);
    }
    const showOrbit = outer && u.blend.value > 0;
    if (showOrbit) outer?.render(progress, time, offset);
    stars.visible = u.blend.value < 1;
    renderer.autoClear = !showOrbit;
    renderer.render(scene, camera);
    renderer.autoClear = true;
  }

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const ms = now - last;
    if (ms < (mobile || Math.abs(target - progress) < 0.0001 ? 32 : 16)) return;
    last = now;
    // Reduce the fill rate only after sustained slow frames.
    slowFrames = ms > 46 ? slowFrames + 1 : Math.max(0, slowFrames - 2);
    if (slowFrames > 35 && scale > 0.67) {
      scale *= 0.8;
      slowFrames = 0;
      fit();
    }
    render(Math.min(0.1, ms / 1000));
  }
  function resume() {
    cancelAnimationFrame(frame);
    if (document.hidden || lost) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function contextLost(e: Event) {
    e.preventDefault();
    lost = true;
    root.classList.remove('is-ready');
    root.dataset.quality = 'static';
    resume();
  }
  function restored() {
    lost = false;
    outer?.invalidate();
    resize();
    render(0);
    root.classList.add('is-ready');
    resume();
  }
  resize();
  progress = target;
  distance = exit;
  render(0);
  const observer = new ResizeObserver(frameHorizon);
  if (intro?.parentElement) observer.observe(intro.parentElement);
  addEventListener('scroll', updateScroll, { passive: true });
  addEventListener('resize', resize);
  addEventListener('pointermove', move, { passive: true });
  document.addEventListener('pointerleave', resetPointer);
  document.addEventListener('visibilitychange', resume);
  canvas.addEventListener('webglcontextlost', contextLost);
  canvas.addEventListener('webglcontextrestored', restored);
  root.classList.add('is-ready');
  resume();
  return {
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      outer?.dispose();
      removeEventListener('scroll', updateScroll);
      removeEventListener('resize', resize);
      removeEventListener('pointermove', move);
      document.removeEventListener('pointerleave', resetPointer);
      document.removeEventListener('visibilitychange', resume);
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', restored);
      [backdrop, stars].forEach((object) => {
        object.material.dispose();
        object.geometry.dispose();
      });
      maps.forEach((map) => map.dispose());
      renderer.dispose();
      root.classList.remove('is-ready');
      root.dataset.quality = 'static';
    },
  };
}
