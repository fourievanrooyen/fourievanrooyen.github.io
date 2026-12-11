import * as THREE from 'three';

const vertexShader = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const layerCount = 8;

const cloudSampling = /* glsl */`
  precision highp sampler2DArray;
  uniform sampler2DArray uVolume;
  uniform vec3 uCloudCenter;
  uniform vec3 uObserver;
  const float layerThickness = 32.0 / float(LAYER_COUNT);

  float layerDistance(int layer) {
    return uObserver.z - uCloudCenter.z - 16.0 + (float(layer) + .5) * layerThickness;
  }

  vec4 readLayer(vec2 raySlope, float distance, int layer) {
    vec2 local = uObserver.xy - uCloudCenter.xy + raySlope * distance;
    vec2 uv = local / vec2(233.2, 151.36) + .5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0);
    return texture(uVolume, vec3(uv, float(layer)));
  }
`;

function makeVolumeLayers() {
  const width = 144;
  const height = 96;
  const slicesPerLayer = 8;
  const depth = layerCount * slicesPerLayer;
  const channelsPerLayer = width * height * 4;
  const data = new Uint8Array(channelsPerLayer * layerCount);
  const integrated = new Float32Array(channelsPerLayer);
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
  const smoothstep = THREE.MathUtils.smoothstep;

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
        const offset = (iy * width + ix) * 4;

        // Integrate each slab once. RGB stores its light, and alpha stores its extinction.
        const boundary = 1 - smoothstep(Math.max(Math.abs(x) / 2.65, Math.abs(y) / 1.72), .88, 1);
        const step = boundary / depth;
        const dust = Math.min(1, (outerCloud + .75 * sheet) * fade);
        const gas = Math.min(1, blue * fade);
        const ridge = Math.min(1, (rim + litEdge + .76 * tendrils) * fade);
        const soot = Math.min(1, shadow * fade);
        const remaining = 1 - integrated[offset + 3];
        const copper = dust * (1 - .82 * soot) * 5.7;
        const copperTone = smoothstep(x, -.5, 1.4);
        const cool = gas * 3.2;
        const coolTone = Math.min(1, gas * 1.35);
        const glow = ridge * ridge * 10;
        const glowTone = smoothstep(x, -.17, 1.25);
        integrated[offset] += remaining * step *
          (copper * (.88 - .03 * copperTone) + cool * (.20 + .34 * coolTone) + glow * (1 - .08 * glowTone));
        integrated[offset + 1] += remaining * step *
          (copper * (.48 - .15 * copperTone) + cool * (.33 + .42 * coolTone) + glow * (.71 - .18 * glowTone));
        integrated[offset + 2] += remaining * step *
          (copper * .20 + cool * (.63 + .37 * coolTone) + glow * (.38 + .10 * glowTone));
        integrated[offset + 3] += remaining * (1 - Math.exp(-(dust * 4.65 + gas * .38 + soot * 7) * step));
      }
    }
    if ((iz + 1) % slicesPerLayer === 0) {
      const destination = Math.floor(iz / slicesPerLayer) * channelsPerLayer;
      for (let i = 0; i < channelsPerLayer; i += 4) {
        data[destination + i] = toByte(Math.sqrt(integrated[i] * .5));
        data[destination + i + 1] = toByte(Math.sqrt(integrated[i + 1] * .5));
        data[destination + i + 2] = toByte(Math.sqrt(integrated[i + 2] * .5));
        data[destination + i + 3] = toByte(integrated[i + 3]);
      }
      integrated.fill(0);
    }
  }

  const volume = new THREE.DataArrayTexture(data, width, height, layerCount);
  volume.format = THREE.RGBAFormat;
  volume.minFilter = THREE.LinearFilter;
  volume.magFilter = THREE.LinearFilter;
  volume.needsUpdate = true;
  return volume;
}

function makeStars(
  count: number,
  random: () => number,
  cloudUniforms: { uVolume: { value: THREE.DataArrayTexture }; uCloudCenter: { value: THREE.Vector3 }; uObserver: { value: THREE.Vector3 } },
  resolution: THREE.Vector2,
) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const luminosity = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const azimuth = random() * Math.PI * 2;
    const latitude = random() * 2 - 1;
    const horizontal = Math.sqrt(1 - latitude * latitude);
    const depth = 44 + 108 * random() ** .7;
    const offset = i * 3;
    positions[offset] = Math.cos(azimuth) * horizontal * depth;
    positions[offset + 1] = latitude * depth;
    positions[offset + 2] = Math.sin(azimuth) * horizontal * depth;

    const temperature = random();
    colors[offset] = 1 - .36 * temperature;
    colors[offset + 1] = .77 + .10 * temperature;
    colors[offset + 2] = .59 + .41 * temperature;
    luminosity[i] = random() ** 6;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aTint', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aLuminosity', new THREE.BufferAttribute(luminosity, 1));
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    defines: { LAYER_COUNT: layerCount },
    uniforms: { ...cloudUniforms, uResolution: { value: resolution } },
    vertexShader: /* glsl */`
      uniform vec2 uResolution;
      attribute vec3 aTint;
      attribute float aLuminosity;
      varying vec3 vTint;
      varying float vLuminosity;
      varying vec3 vWorldPosition;

      void main() {
        vec4 eye = modelViewMatrix * vec4(position, 1.0);
        float distanceToCamera = length(eye.xyz);
        float focalPixels = projectionMatrix[1][1] * uResolution.y * .5;
        float width = .25 + 1.45 * aLuminosity * aLuminosity;
        gl_PointSize = clamp(width * focalPixels / max(1.0, distanceToCamera), 1.8, 21.0);
        vLuminosity = aLuminosity / (1.0 + distanceToCamera * .0035);
        vTint = mix(aTint, vec3(1.0), aLuminosity * .32);
        vWorldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * eye;
      }
    `,
    fragmentShader: /* glsl */`
      ${cloudSampling}
      varying vec3 vTint;
      varying float vLuminosity;
      varying vec3 vWorldPosition;
      out vec4 outputColor;

      void main() {
        vec2 offset = gl_PointCoord * 2.0 - 1.0;
        float radius = length(offset);
        float core = exp(-7.0 * radius * radius) * (.10 + .87 * vLuminosity);
        float halo = exp(-3.7 * radius) * vLuminosity * .22;
        float spikes = exp(-27.0 * min(abs(offset.x), abs(offset.y)) - 3.9 * radius)
          * smoothstep(.42, .73, vLuminosity) * .27;
        float transmission = 1.0;
        vec3 starRay = vWorldPosition - uObserver;
        float starDepth = -starRay.z;
        // Sample only the dust between the eye and this particular star.
        if (starDepth > layerDistance(0) - .5 * layerThickness) {
          vec2 raySlope = starRay.xy / starDepth;
          for (int layer = 0; layer < LAYER_COUNT; layer++) {
            float distance = layerDistance(layer);
            if (starDepth <= distance - .5 * layerThickness) break;
            float fraction = smoothstep(distance - .5 * layerThickness, distance + .5 * layerThickness, starDepth);
            transmission *= 1.0 - fraction * readLayer(raySlope, distance, layer).a;
          }
        }
        float edge = 1.0 - smoothstep(.72, 1.0, radius);
        outputColor = vec4(vTint, (core + halo + spikes) * edge * transmission);
      }
    `,
  });
  return new THREE.Points(geometry, material);
}

export function createNebula(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  mobile: boolean,
  center: THREE.Vector3,
  random: () => number,
) {
  const volume = makeVolumeLayers();
  const target = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const cloudUniforms = {
    uVolume: { value: volume },
    uCloudCenter: { value: center.clone().add(new THREE.Vector3(8.2, 0, -68)) },
    uObserver: { value: new THREE.Vector3() },
  };
  const pose = new THREE.Matrix4();
  const projection = new THREE.Vector2();
  const resolution = new THREE.Vector2();
  const geometry = new THREE.PlaneGeometry(2, 2);
  const volumeMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    defines: { LAYER_COUNT: layerCount },
    uniforms: { ...cloudUniforms, uCameraWorld: { value: pose }, uImagePlane: { value: projection } },
    vertexShader: /* glsl */`
      uniform mat4 uCameraWorld;
      uniform vec2 uImagePlane;
      varying vec3 vViewingRay;

      void main() {
        vViewingRay = mat3(uCameraWorld) * vec3(position.xy * uImagePlane, -1.0);
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      ${cloudSampling}
      varying vec3 vViewingRay;
      out vec4 outputColor;

      void main() {
        vec3 light = vec3(0.0);
        float transmittance = 1.0;
        // The orbit always lies in front of the cloud's nearest face.
        // Rays facing away from it see open space.
        if (vViewingRay.z < -.0001) {
          vec2 raySlope = vViewingRay.xy / -vViewingRay.z;
          for (int layer = 0; layer < LAYER_COUNT; layer++) {
            vec4 slab = readLayer(raySlope, layerDistance(layer), layer);
            light += transmittance * 2.0 * slab.rgb * slab.rgb;
            transmittance *= 1.0 - slab.a;
          }
        }
        vec3 color = vec3(.018, .024, .050) + .78 * (1.0 - exp(-light));
        outputColor = vec4(color, 1.0);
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
    uniforms: { uGas: { value: target.texture } },
    vertexShader,
    fragmentShader: /* glsl */`
      uniform sampler2D uGas;
      varying vec2 vUv;

      void main() {
        gl_FragColor = vec4(texture2D(uGas, vUv).rgb, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(geometry, skyMaterial);
  sky.frustumCulled = false;
  sky.renderOrder = -100;
  const stars = makeStars(mobile ? 20_000 : 40_000, random, cloudUniforms, resolution);
  stars.position.copy(center);
  // Opaque planets write depth first, then the stars blend behind the transparent rings.
  stars.renderOrder = -10;
  scene.add(sky, stars);

  let dirty = true;
  return {
    resize(width: number, height: number) {
      renderer.getDrawingBufferSize(resolution);
      const scale = Math.min(mobile ? .40 : .54, (mobile ? 360 : 560) / Math.max(1, width), 380 / Math.max(1, height));
      target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
      dirty = true;
    },
    render(camera: THREE.PerspectiveCamera) {
      if (!dirty && pose.equals(camera.matrixWorld)) return;
      pose.copy(camera.matrixWorld);
      cloudUniforms.uObserver.value.setFromMatrixPosition(pose);
      const matrix = camera.projectionMatrix.elements;
      projection.set(1 / matrix[0], 1 / matrix[5]);
      renderer.setRenderTarget(target);
      renderer.render(dustScene, screenCamera);
      renderer.setRenderTarget(null);
      dirty = false;
    },
    invalidate() {
      dirty = true;
    },
    dispose() {
      scene.remove(sky, stars);
      stars.geometry.dispose();
      stars.material.dispose();
      geometry.dispose();
      volumeMaterial.dispose();
      skyMaterial.dispose();
      volume.dispose();
      target.dispose();
    },
  };
}
