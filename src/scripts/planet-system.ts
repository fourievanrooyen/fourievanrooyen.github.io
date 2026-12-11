import * as THREE from 'three';

const planetRadius = 3.45;
const polarScale = .902;
const ringInner = 1.234;
const ringOuter = 2.326;

const surfaceVertex = /* glsl */`
  uniform mat3 uWorldToPlanet;
  uniform vec3 uCenter;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec3 vPlanetPosition;

  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vec4 view = viewMatrix * world;
    vUv = uv;
    vNormal = normalize(normalMatrix * normal);
    vViewPosition = view.xyz;
    vPlanetPosition = uWorldToPlanet * (world.xyz - uCenter);
    gl_Position = projectionMatrix * view;
  }
`;

const planetShadows = /* glsl */`
  uniform vec3 uSunLocal;
  uniform vec3 uPlanetRadii;
  uniform vec2 uRingBounds;
  uniform sampler2D uRingProfile;

  vec4 sampleRings(float radius) {
    float f = (radius - uRingBounds.x) / (uRingBounds.y - uRingBounds.x);
    return texture2D(uRingProfile, vec2(f, .5));
  }

  float planetTransmission(vec3 from) {
    vec3 relative = from / uPlanetRadii;
    vec3 ray = normalize(uSunLocal / uPlanetRadii);
    float along = dot(relative, ray);
    float altitude = length(relative - ray * along);
    return mix(smoothstep(.980, 1.022, altitude), 1.0, step(0.0, along));
  }

  float ringTransmission(vec3 from) {
    if (abs(uSunLocal.y) < .001) return 1.0;
    float distance = -from.y / uSunLocal.y;
    if (distance <= 0.0) return 1.0;
    float radius = length((from + uSunLocal * distance).xz) / uPlanetRadii.x;
    float opacity = sampleRings(radius).a * 2.65;
    return exp(-opacity / max(.12, abs(uSunLocal.y)));
  }
`;

function makeRingProfile() {
  const size = 2048;
  const pixels = new Uint8Array(size * 4);
  const smooth = THREE.MathUtils.smoothstep;
  const unorm = (v: number) => Math.round(255 * THREE.MathUtils.clamp(v, 0, 1));
  const band = (r: number, start: number, end: number, edge: number) =>
    smooth(r, start, start + edge) * (1 - smooth(r, end - edge, end));
  const gap = (r: number, center: number, width: number) =>
    smooth(Math.abs(r - center), width * .48, width * .72);

  for (let i = 0; i < size; i += 1) {
    const r = THREE.MathUtils.lerp(ringInner, ringOuter, (i + .5) / size);
    const structure = .49 + .17 * Math.sin(r * 155 + 2 * Math.sin(r * 44))
      + .10 * Math.sin(r * 348) + .08 * Math.sin(r * 680 + 2 * Math.sin(r * 82))
      + .06 * Math.sin(r * 1210);
    // Radii are multiples of Saturn's equatorial radius. The gaps retain distinct optical depths.
    const c = band(r, 1.239, 1.526, .002) * (.08 + .20 * structure) * gap(r, 1.452, .007);
    const b = band(r, 1.526, 1.950, .003) * (.63 + 1.35 * structure + .12 * Math.sin(r * 79));
    const division = band(r, 1.950, 2.030, .001) * (.020 + .028 * structure)
      * gap(r, 1.954, .004);
    const a = band(r, 2.030, 2.270, .0015) * (.34 + .57 * structure)
      * gap(r, 2.214, .007) * gap(r, 2.265, .003);
    const f = band(r, 2.3165, 2.323, .001) * (.075 + .09 * structure);
    const depth = c + b + division + a + f;
    const brightness = .58 + .35 * structure;
    const warmth = (c * .22 + b * .065 + a * .02) / Math.max(depth, .01);
    const offset = i * 4;
    pixels[offset] = unorm(brightness);
    pixels[offset + 1] = unorm(brightness * (.95 - warmth * .45));
    pixels[offset + 2] = unorm(brightness * (.88 - warmth));
    pixels[offset + 3] = unorm(depth / 2.65);
  }
  const texture = new THREE.DataTexture(pixels, size, 1);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

export function createPlanetSystem(scene: THREE.Scene, renderer: THREE.WebGLRenderer, mobile: boolean) {
  const assembly = new THREE.Group();
  assembly.position.set(mobile ? 6.25 : 8, mobile ? 3.4 : 5.55, -18.2);
  assembly.rotation.set(.43, -.12, -.33);
  scene.add(assembly);

  const sunlight = new THREE.Vector3(-.53, .49, .70).normalize();
  const localRotation = assembly.quaternion.clone().invert();
  const viewSun = new THREE.Vector3();
  const ringProfile = makeRingProfile();
  const uniforms = {
    uCenter: { value: assembly.position },
    uWorldToPlanet: { value: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(localRotation)) },
    uSunLocal: { value: sunlight.clone().applyQuaternion(localRotation) },
    uPlanetRadii: { value: new THREE.Vector3(planetRadius, planetRadius * polarScale, planetRadius) },
    uRingBounds: { value: new THREE.Vector2(ringInner, ringOuter) },
    uRingProfile: { value: ringProfile },
    uViewSun: { value: viewSun },
  };

  const textures: THREE.Texture[] = [ringProfile];
  const loader = new THREE.TextureLoader();
  const anisotropy = Math.min(mobile ? 2 : 4, renderer.capabilities.getMaxAnisotropy());
  let disposed = false;
  const loadSurface = (url: string, fallback: number[]) => {
    const placeholder = new THREE.DataTexture(new Uint8Array(fallback), 1, 1);
    placeholder.colorSpace = THREE.SRGBColorSpace;
    placeholder.needsUpdate = true;
    const map = { value: placeholder as THREE.Texture };
    const texture = loader.load(url, (loaded) => {
      if (!disposed) map.value = loaded;
    });
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.anisotropy = anisotropy;
    textures.push(placeholder, texture);
    return map;
  };

  const cloudMap = loadSurface('/images/cassini-saturn-clouds.webp', [211, 190, 160, 255]);
  const gasMaterial = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uCloudMap: cloudMap, uTime: { value: 0 } },
    vertexShader: surfaceVertex,
    fragmentShader: /* glsl */`
      ${planetShadows}
      uniform sampler2D uCloudMap;
      uniform vec3 uViewSun;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPosition;
      varying vec3 vPlanetPosition;

      void main() {
        vec3 normal = normalize(vNormal);
        vec3 eye = normalize(-vViewPosition);
        float mu = max(.001, dot(normal, eye));
        float insolation = dot(normal, uViewSun);
        float daylight = smoothstep(-.035, .055, insolation);
        float diffuse = pow(max(insolation, 0.0), .72) * mix(.60, 1.0, sqrt(mu));
        float latitude = vUv.y * 2.0 - 1.0;
        float shear = sin(latitude * 25.0) * .62 + sin(latitude * 10.0) * .38;
        vec3 clouds = texture2D(uCloudMap, vec2(vUv.x + uTime * .00047 * shear, vUv.y)).rgb;
        float shadow = mix(1.0, ringTransmission(vPlanetPosition), daylight);
        float polar = smoothstep(.35, .93, abs(latitude));
        float mist = pow(1.0 - mu, 3.0) * daylight * (.19 + .81 * shadow);
        vec3 haze = mix(vec3(.17, .12, .08), vec3(.12, .23, .39), .40 + .60 * polar);
        vec3 night = clouds * vec3(.010, .014, .021);
        gl_FragColor = vec4(night + clouds * diffuse * (.12 + .88 * shadow) * .94 + haze * mist, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const globe = new THREE.Mesh(
    new THREE.SphereGeometry(planetRadius, mobile ? 52 : 96, mobile ? 36 : 64).scale(1, polarScale, 1),
    gasMaterial,
  );
  globe.rotation.y = -.28;
  assembly.add(globe);

  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(planetRadius + .065, mobile ? 44 : 76, mobile ? 32 : 52).scale(1, polarScale, 1),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms,
      vertexShader: surfaceVertex,
      fragmentShader: /* glsl */`
        uniform vec3 uViewSun;
        varying vec3 vNormal;
        varying vec3 vViewPosition;

        void main() {
          vec3 normal = normalize(vNormal);
          float mu = max(0.0, dot(normal, normalize(-vViewPosition)));
          float light = smoothstep(-.12, .5, dot(normal, uViewSun));
          float scatter = pow(1.0 - mu, 8.0) * smoothstep(.015, .12, mu);
          gl_FragColor = vec4(.40, .64, .91, scatter * light * .20);
        }
      `,
    }),
  );
  assembly.add(atmosphere);

  const rings = new THREE.Mesh(
    new THREE.RingGeometry(planetRadius * ringInner, planetRadius * ringOuter, mobile ? 160 : 256),
    new THREE.ShaderMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
      uniforms,
      vertexShader: surfaceVertex,
      fragmentShader: /* glsl */`
        ${planetShadows}
        uniform mat3 uWorldToPlanet;
        uniform vec3 uCenter;
        varying vec3 vPlanetPosition;

        void main() {
          float radius = length(vPlanetPosition.xz) / uPlanetRadii.x;
          vec4 profile = sampleRings(radius);
          float depth = profile.a * 2.65;
          if (depth < .001) discard;
          vec3 eye = normalize(uWorldToPlanet * (cameraPosition - uCenter) - vPlanetPosition);
          float mu = max(.08, abs(eye.y));
          float muSun = max(.12, abs(uSunLocal.y));
          float reflecting = step(0.0, eye.y * uSunLocal.y);
          float opacity = 1.0 - exp(-depth / mu);
          float transmission = exp(-depth / muSun);
          float phase = clamp(dot(eye, uSunLocal), -1.0, 1.0);
          float reflected = (.34 + .31 * muSun / (mu + muSun)) * (.83 + .17 * max(phase, 0.0));
          float scattered = (.082 + .58 * transmission) * (1.0 + .28 * pow(max(-phase, 0.0), 2.4));
          float sunlit = planetTransmission(vPlanetPosition);
          vec3 lighting = vec3(.013, .018, .026) + sunlit * mix(scattered, reflected, reflecting);
          gl_FragColor = vec4(profile.rgb * lighting, opacity);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  rings.rotation.x = -Math.PI / 2;
  rings.renderOrder = 1;
  assembly.add(rings);

  const moonOrbit = new THREE.Group();
  moonOrbit.position.copy(assembly.position);
  moonOrbit.rotation.set(.10, -.05, .18);
  scene.add(moonOrbit);
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(.60, mobile ? 40 : 64, mobile ? 28 : 48),
    new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uMoonMap: loadSurface('/images/cassini-rhea-surface.webp', [158, 160, 164, 128]) },
      vertexShader: surfaceVertex,
      fragmentShader: /* glsl */`
        ${planetShadows}
        uniform sampler2D uMoonMap;
        uniform vec3 uViewSun;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewPosition;
        varying vec3 vPlanetPosition;

        void main() {
          vec4 terrain = texture2D(uMoonMap, vUv);
          vec3 normal = normalize(vNormal);
          vec3 eye = normalize(-vViewPosition);
          float mu = max(.025, dot(normal, eye));
          vec3 tangentX = dFdx(vViewPosition);
          vec3 tangentY = dFdy(vViewPosition);
          vec3 r1 = cross(tangentY, normal);
          vec3 r2 = cross(normal, tangentX);
          float determinant = dot(tangentX, r1);
          vec3 gradient = sign(determinant) * (dFdx(terrain.a) * r1 + dFdy(terrain.a) * r2);
          normal = normalize(max(abs(determinant), 1e-8) * normal - gradient * (.011 * smoothstep(.06, .35, mu)));
          float light = dot(normal, uViewSun);
          float lit = max(0.0, light);
          float diffuse = (.72 * lit / (lit + mu + .06) + .28 * lit) * smoothstep(-.012, .018, light);
          float shadow = planetTransmission(vPlanetPosition) * ringTransmission(vPlanetPosition);
          vec3 bounced = vec3(.008, .012, .019);
          gl_FragColor = vec4(terrain.rgb * (bounced + diffuse * shadow * 1.65), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  moonOrbit.add(moon);

  return {
    update(camera: THREE.Camera, time: number) {
      viewSun.copy(sunlight).transformDirection(camera.matrixWorldInverse);
      globe.rotation.y = -.28 + time * .021;
      gasMaterial.uniforms.uTime.value = time;
      const phase = 2.28 + time * .012;
      moon.position.set(Math.cos(phase) * 13.1, 0, Math.sin(phase) * 13.1);
      moon.rotation.y = -.65 - phase;
    },
    disposeTextures() {
      disposed = true;
      textures.forEach((texture) => texture.dispose());
    },
  };
}
