import * as THREE from 'three';

const vertexShader = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

function makeVolume() {
  const width = 144;
  const height = 96;
  const depth = 64;
  const data = new Uint8Array(width * height * depth * 4);
  const noiseGrid = new Float32Array(64 ** 3);
  let seed = 19771118;
  for (let i = 0; i < noiseGrid.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    noiseGrid[i] = seed / 4294967296;
  }

  // The same continuous noise field crosses every slice of the volume.
  const noise = (x: number, y: number, z: number) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const fx = x - x0, fy = y - y0, fz = z - z0;
    const tx = fx * fx * (3 - 2 * fx);
    const ty = fy * fy * (3 - 2 * fy);
    const tz = fz * fz * (3 - 2 * fz);
    const a = x0 & 63, b = (x0 + 1) & 63;
    const c = (y0 & 63) << 6, d = ((y0 + 1) & 63) << 6;
    const e = (z0 & 63) << 12, f = ((z0 + 1) & 63) << 12;
    const near = (1 - ty) * THREE.MathUtils.lerp(noiseGrid[a | c | e], noiseGrid[b | c | e], tx)
      + ty * THREE.MathUtils.lerp(noiseGrid[a | d | e], noiseGrid[b | d | e], tx);
    const far = (1 - ty) * THREE.MathUtils.lerp(noiseGrid[a | c | f], noiseGrid[b | c | f], tx)
      + ty * THREE.MathUtils.lerp(noiseGrid[a | d | f], noiseGrid[b | d | f], tx);
    return THREE.MathUtils.lerp(near, far, tz);
  };
  const gaussian = (value: number) => Math.exp(-value * value);
  const toByte = (value: number) => Math.round(255 * THREE.MathUtils.clamp(value, 0, 1));

  for (let iz = 0; iz < depth; iz += 1) {
    const z = (iz + .5) / depth * 2 - 1;
    const fade = 1 - THREE.MathUtils.smoothstep(Math.abs(z), .72, 1);
    for (let iy = 0; iy < height; iy += 1) {
      const y = ((iy + .5) / height * 2 - 1) * 1.72;
      for (let ix = 0; ix < width; ix += 1) {
        const x = ((ix + .5) / width * 2 - 1) * 2.65;
        const swell = noise(x * 2.2 + 20, y * 2.6, z * 1.8) - .5;
        const folds = noise(x * 5.6, y * 6.5 + z * 2.4, z * 3.1 + 12);
        const wisps = noise(x * 14.8 + folds * 2.6, y * 15.2 - x * 4, z * 6.2);
        const grains = noise(x * 28, y * 25, z * 13);
        const turbulence = .51 * swell + .26 * (folds - .5) + .16 * (wisps - .5) + .07 * (grains - .5);

        // An excavated blue cavity opens between copper walls at different depths.
        const cx = (x - .32 + z * .24 + swell * .39) / (1.04 + .15 * z);
        const cy = (y - .02 - x * .20 + z * .12 + (folds - .5) * .19) / (.76 + .11 * z);
        const radius = Math.sqrt(cx * cx + cy * cy);
        const wall = gaussian((radius - (1.03 + swell * .41)) / .31);
        const front = gaussian((z - (.07 + cy * .28 + swell * .55)) / .53);
        const rear = gaussian((z - (.62 - cx * .20)) / .42);
        const filaments = Math.max(0, 1 - 2.15 * Math.abs(folds * .74 + wisps * .26 - .59));
        const cloud = Math.max(0, .55 + swell * 1.6 + .62 * (wisps - .5) + .27 * (grains - .5));
        const outerCloud = wall * cloud * (.53 * front + .52 * rear) * (.29 + filaments * .82);
        const blue = gaussian(radius / .93) * gaussian((z - .49 + swell * .75) / .60)
          * (.14 + cloud * 1.05);

        // A tilted foreground wall crumbles into the cavity in knots and narrow ridges.
        const seams = noise(x * 19 + y * 6, y * 5 + x * 11, z * 1.5 + 31);
        const edge = y + .54 - .66 * x + .15 * Math.sin(x * 3.5) + turbulence + .18 * (seams - .5);
        const shelf = gaussian((z + .37 + .18 * Math.sin(x * 3.8) + swell * .38) / .29)
          * THREE.MathUtils.smoothstep(x, -.20, .48);
        const bank = shelf * gaussian((edge + .12) / .23) * (.27 + 1.3 * cloud);
        const sheet = bank * (1 - THREE.MathUtils.smoothstep(edge, -.02, .040));
        const litEdge = shelf * gaussian((edge - .013) / .046) * (.46 + .80 * filaments + .34 * seams);
        const tendrils = shelf * gaussian((edge - .075 - .16 * folds) / .052)
          * THREE.MathUtils.smoothstep(.68 * seams + .32 * wisps, .49, .67);
        const darkStreaks = bank * THREE.MathUtils.smoothstep(.72 * seams + .28 * wisps, .48, .69);
        const rim = gaussian((radius - .83 - swell * .40) / .14) * (.14 + filaments * .34);
        const shadow = Math.max(darkStreaks, wall * front * Math.max(0, .6 * (folds - .5)));
        const offset = ((iz * height + iy) * width + ix) * 4;
        data[offset] = toByte((outerCloud + .75 * sheet) * fade);
        data[offset + 1] = toByte(blue * fade);
        data[offset + 2] = toByte((rim + litEdge + .76 * tendrils) * fade);
        data[offset + 3] = toByte(shadow * fade);
      }
    }
  }

  const volume = new THREE.Data3DTexture(data, width, height, depth);
  volume.format = THREE.RGBAFormat;
  volume.minFilter = THREE.LinearFilter;
  volume.magFilter = THREE.LinearFilter;
  volume.needsUpdate = true;
  return volume;
}

export function createNebula(scene: THREE.Scene, renderer: THREE.WebGLRenderer, mobile: boolean) {
  const volume = makeVolume();
  const target = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const origin = new THREE.Vector2();
  const view = new THREE.Vector2();
  const geometry = new THREE.PlaneGeometry(2, 2);
  const volumeMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    defines: { SAMPLE_COUNT: mobile ? 30 : 46 },
    uniforms: { uVolume: { value: volume }, uOrigin: { value: origin }, uView: { value: view } },
    vertexShader,
    fragmentShader: /* glsl */`
      precision highp sampler3D;
      uniform sampler3D uVolume;
      uniform vec2 uOrigin;
      uniform vec2 uView;
      varying vec2 vUv;
      out vec4 outputColor;

      void main() {
        vec2 imagePlane = (vUv * 2.0 - 1.0) * uView;
        vec3 light = vec3(0.0);
        float transmittance = 1.0;
        // Integrate emission and extinction along a perspective ray through the gas.
        for (int i = 0; i < SAMPLE_COUNT; i++) {
          float stepDepth = (float(i) + .5) / float(SAMPLE_COUNT);
          vec2 xy = imagePlane * (.88 + .38 * stepDepth) + uOrigin * (1.0 - .57 * stepDepth);
          vec3 samplePoint = vec3(xy / vec2(5.30, 3.44) + .5, stepDepth);
          vec4 gas = texture(uVolume, samplePoint);
          float boundary = 1.0 - smoothstep(.88, 1.0, max(abs(xy.x) / 2.65, abs(xy.y) / 1.72));
          vec3 warm = mix(vec3(.88, .48, .20), vec3(.85, .33, .20), smoothstep(-.5, 1.4, xy.x));
          vec3 cool = mix(vec3(.20, .33, .63), vec3(.54, .75, 1.0), min(1.0, gas.g * 1.35));
          vec3 copper = warm * (1.0 - .82 * gas.a);
          vec3 lightRim = mix(vec3(1.0, .71, .38), vec3(.92, .53, .48), smoothstep(-.17, 1.25, xy.x));
          vec3 emission = copper * gas.r * 5.7 + cool * gas.g * 3.2 + lightRim * gas.b * gas.b * 10.0;
          light += transmittance * emission * (boundary / float(SAMPLE_COUNT));
          transmittance *= exp(-(gas.r * 4.65 + gas.g * .38 + gas.a * 7.0) * boundary / float(SAMPLE_COUNT));
        }
        vec3 color = vec3(.018, .024, .050) + .78 * (1.0 - exp(-light));
        outputColor = vec4(color, transmittance);
      }
    `,
  });
  const dustScene = new THREE.Scene();
  const dust = new THREE.Mesh(geometry, volumeMaterial);
  dust.frustumCulled = false;
  dustScene.add(dust);
  const screenCamera = new THREE.Camera();

  const skyMaterial = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { uGas: { value: target.texture }, uOrigin: { value: origin }, uView: { value: view } },
    vertexShader,
    fragmentShader: /* glsl */`
      uniform sampler2D uGas;
      uniform vec2 uOrigin;
      uniform vec2 uView;
      varying vec2 vUv;

      vec2 hash(vec2 p) {
        vec3 k = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
        k += dot(k, k.yzx + 33.33);
        return fract((k.xx + k.yz) * k.zy);
      }

      vec3 stars(vec2 p, float spacing, float strength) {
        vec2 cell = floor(p * spacing);
        vec2 id = hash(cell);
        vec2 local = fract(p * spacing) - mix(vec2(.24), vec2(.76), id);
        float brightness = pow(hash(cell + 49.0).x, 6.0);
        float size = mix(.032, .125, brightness);
        float blur = length(fwidth(p * spacing)) * .26;
        float core = exp(-dot(local, local) / (size * size + blur * blur));
        float glow = exp(-length(local) * 17.0) * brightness * .19;
        float spikes = exp(-min(abs(local.x), abs(local.y)) * 99.0 - length(local) * 8.0)
          * smoothstep(.84, 1.0, brightness) * .34;
        vec3 color = mix(vec3(1.0, .75, .54), vec3(.61, .78, 1.0), id.y);
        return color * (core * (.055 + brightness * .77) + glow + spikes) * strength;
      }

      void main() {
        vec4 gas = texture2D(uGas, vUv);
        vec2 p = (vUv * 2.0 - 1.0) * uView;
        vec3 farStars = stars(p * 1.39 + uOrigin * .29, 62.0, .53) * mix(.24, .94, gas.a);
        vec3 nearStars = stars(p * .82 + uOrigin * .96 + 19.5, 36.0, .53);
        vec3 brightStars = stars(p + uOrigin * .67 + 43.0, 9.0, .71);
        gl_FragColor = vec4(gas.rgb + farStars + nearStars + brightStars, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(geometry, skyMaterial);
  sky.frustumCulled = false;
  sky.renderOrder = -100;
  scene.add(sky);

  let dirty = true;
  const lastOrigin = new THREE.Vector2();
  return {
    resize(width: number, height: number) {
      const aspect = width / Math.max(1, height);
      view.set(THREE.MathUtils.clamp(aspect, .70, 2.04), 1);
      const scale = Math.min(mobile ? .43 : .58, (mobile ? 420 : 720) / Math.max(1, width), 500 / Math.max(1, height));
      target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      dirty = true;
    },
    render(angle: number) {
      const x = .32 * Math.sin(angle) + (mobile ? .32 : .06);
      const y = .13 * Math.sin(angle * 2) + .09 * (Math.cos(angle) - 1);
      if (!dirty && lastOrigin.distanceToSquared(origin.set(x, y)) < .000025) {
        origin.copy(lastOrigin);
        return;
      }
      origin.set(x, y);
      renderer.setRenderTarget(target);
      renderer.render(dustScene, screenCamera);
      renderer.setRenderTarget(null);
      lastOrigin.copy(origin);
      dirty = false;
    },
    invalidate() {
      dirty = true;
    },
    dispose() {
      scene.remove(sky);
      geometry.dispose();
      volumeMaterial.dispose();
      skyMaterial.dispose();
      volume.dispose();
      target.dispose();
    },
  };
}
