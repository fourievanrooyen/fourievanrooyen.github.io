import * as THREE from 'three';

const vertexShader = /* glsl */`
  uniform mat4 uCameraWorld;
  uniform vec2 uImagePlane;
  varying vec2 vUv;
  varying vec3 vViewingRay;
  void main() {
    vUv = uv;
    vViewingRay = mat3(uCameraWorld) * vec3(position.xy * uImagePlane, -1.0);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const layerCount = 8;

const cloudSampling = /* glsl */`
  uniform sampler2D uVolume;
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
    // Each tile stores eight integrated samples through one spatial depth interval.
    vec2 tile = vec2(float(layer % 4), float(layer / 4));
    vec2 cell = (uv * vec2(383.0, 255.0) + .5) / vec2(384.0, 256.0);
    return texture(uVolume, (tile + cell) / vec2(4.0, 2.0));
  }
`;

function makeStars(
  count: number,
  random: () => number,
  cloudUniforms: { uVolume: { value: THREE.Texture }; uCloudCenter: { value: THREE.Vector3 }; uObserver: { value: THREE.Vector3 }; uSunDirection: { value: THREE.Vector3 } },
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
      uniform vec3 uSunDirection;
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
        float sunlight = smoothstep(.997, .9998, dot(normalize(starRay), uSunDirection));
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
        outputColor = vec4(vTint, (core + halo + spikes) * edge * transmission * (1.0 - sunlight));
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
  sunlight: THREE.Vector3,
) {
  let dirty = true;
  let disposed = false;
  const emptyVolume = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  emptyVolume.needsUpdate = true;
  const volume = new THREE.TextureLoader().load('/images/roman-carina-volume.webp', (loaded) => {
    if (disposed) return;
    cloudUniforms.uVolume.value = loaded;
    dirty = true;
  });
  volume.flipY = false;
  volume.generateMipmaps = false;
  volume.minFilter = THREE.LinearFilter;
  volume.magFilter = THREE.LinearFilter;
  const target = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const cloudUniforms = {
    uVolume: { value: emptyVolume as THREE.Texture },
    uCloudCenter: { value: center.clone().add(new THREE.Vector3(8.2, 0, -68)) },
    uObserver: { value: new THREE.Vector3() },
    uSunDirection: { value: sunlight },
  };
  const pose = new THREE.Matrix4();
  const projection = new THREE.Vector2();
  const viewUniforms = { uCameraWorld: { value: pose }, uImagePlane: { value: projection } };
  const resolution = new THREE.Vector2();
  const geometry = new THREE.PlaneGeometry(2, 2);
  const volumeMaterial = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    depthTest: false,
    depthWrite: false,
    defines: { LAYER_COUNT: layerCount },
    uniforms: { ...cloudUniforms, ...viewUniforms },
    vertexShader,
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
    uniforms: { ...viewUniforms, uGas: { value: target.texture }, uSunDirection: cloudUniforms.uSunDirection },
    vertexShader,
    fragmentShader: /* glsl */`
      uniform sampler2D uGas;
      uniform vec3 uSunDirection;
      varying vec2 vUv;
      varying vec3 vViewingRay;

      void main() {
        vec3 color = texture2D(uGas, vUv).rgb;
        vec3 look = normalize(vViewingRay);
        if (dot(look, uSunDirection) > .992) {
          float angle = length(cross(look, uSunDirection));
          float feather = max(.00020, fwidth(angle));
          const float diskRadius = .0021;
          float disk = 1.0 - smoothstep(diskRadius - feather * .42, diskRadius + feather * .42, angle);
          float brilliance = 3.4 * disk + 1.35 * exp(-angle / .006) + .42 * exp(-angle / .022);
          color = 1.0 - (1.0 - color) * exp(-vec3(1.0, .85, .64) * brilliance);
        }
        gl_FragColor = vec4(color, 1.0);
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
      disposed = true;
      scene.remove(sky, stars);
      stars.geometry.dispose();
      stars.material.dispose();
      geometry.dispose();
      volumeMaterial.dispose();
      skyMaterial.dispose();
      volume.dispose();
      emptyVolume.dispose();
      target.dispose();
    },
  };
}
