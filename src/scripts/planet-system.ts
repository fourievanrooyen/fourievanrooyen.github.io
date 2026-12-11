import * as THREE from 'three';

const planetRadius = 3.45;
const polarScale = .902;
const ringInner = 1.234;
const ringOuter = 2.326;

// Orbital order and relative sizes follow Saturn's large visible moons.
// Distances are compressed so the moons can be seen at different points in the portfolio orbit.
const moonOrbits = [
  { name: 'Mimas', tile: 0, size: .16, distance: 10.6, phase: 1.54, speed: .024, inclination: .027 },
  { name: 'Enceladus', tile: 1, size: .19, distance: 12.1, phase: 4.91, speed: .019, inclination: .001 },
  { name: 'Tethys', tile: 2, size: .30, distance: 13.5, phase: 5.21, speed: .016, inclination: .019 },
  { name: 'Dione', tile: 3, size: .32, distance: 15.8, phase: 1.64, speed: .013, inclination: .002 },
  { name: 'Rhea', tile: 4, size: .45, distance: 18.2, phase: 4.28, speed: .009, inclination: .006 },
  { name: 'Titan', tile: 6, size: .91, distance: 22.5, phase: 4.80, speed: .005, inclination: .005 },
  { name: 'Hyperion', tile: 7, size: .145, distance: 26, phase: 1.07, speed: .004, inclination: .011 },
  { name: 'Iapetus', tile: 5, size: .43, distance: 34, phase: 2.95, speed: .002, inclination: .133 },
] as const;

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

export function createPlanetSystem(scene: THREE.Scene, renderer: THREE.WebGLRenderer, mobile: boolean, sunlight: THREE.Vector3) {
  const assembly = new THREE.Group();
  assembly.position.set(mobile ? 6.25 : 8, mobile ? 3.4 : 5.55, -18.2);
  assembly.rotation.set(.43, -.12, -.33);
  scene.add(assembly);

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
  const loadSurface = (url: string, fallback: number[], flipY = true) => {
    const placeholder = new THREE.DataTexture(new Uint8Array(fallback), 1, 1);
    placeholder.colorSpace = THREE.SRGBColorSpace;
    placeholder.needsUpdate = true;
    const map = { value: placeholder as THREE.Texture };
    const texture = loader.load(url, (loaded) => {
      if (!disposed) map.value = loaded;
    });
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = flipY;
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

  const moonMap = loadSurface('/images/saturn-moon-atlas.webp', [158, 160, 164, 128], false);
  const moonFragment = /* glsl */`
      ${planetShadows}
      uniform sampler2D uMoonMap;
      uniform vec2 uTile;
      uniform float uTitan;
      uniform vec3 uViewSun;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPosition;
      varying vec3 vPlanetPosition;

      void main() {
        vec2 pixel = uTile * vec2(400.0, 208.0) + vec2(8.5) + vec2(vUv.x, 1.0 - vUv.y) * vec2(383.0, 191.0);
        vec4 terrain = texture2D(uMoonMap, pixel / vec2(1600.0, 416.0));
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
        vec3 daylight = terrain.rgb * (bounced + diffuse * shadow * 1.65);
        float titanHaze = uTitan * pow(1.0 - mu, 4.4) * smoothstep(-.26, .55, light) * shadow;
        vec3 rim = mix(vec3(.51, .20, .055), vec3(.19, .35, .59), pow(1.0 - mu, 5.0));
        gl_FragColor = vec4(daylight + rim * titanHaze * .82, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `;
  const satellites = new THREE.Group();
  satellites.position.copy(assembly.position);
  scene.add(satellites);
  const moons = moonOrbits.map((elements, index) => {
    const frame = new THREE.Group();
    frame.quaternion.copy(assembly.quaternion);
    frame.rotateX(elements.inclination);
    satellites.add(frame);
    const geometry = new THREE.SphereGeometry(elements.size, mobile ? 24 : 40, mobile ? 16 : 30);
    if (elements.name === 'Hyperion') {
      const vertex = geometry.attributes.position;
      for (let i = 0; i < vertex.count; i += 1) {
        const x = vertex.getX(i), y = vertex.getY(i), z = vertex.getZ(i);
        const scale = 1 + .084 * Math.sin((x + 2.2 * y - z) * 46) + .065 * Math.cos((z - x) * 53);
        vertex.setXYZ(i, x * scale * 1.25, y * scale * .82, z * scale);
      }
      geometry.computeVertexNormals();
    }
    const material = new THREE.ShaderMaterial({
      uniforms: {
        ...uniforms,
        uMoonMap: moonMap,
        uTile: { value: new THREE.Vector2(elements.tile % 4, Math.floor(elements.tile / 4)) },
        uTitan: { value: elements.name === 'Titan' ? 1 : 0 },
      },
      vertexShader: surfaceVertex,
      fragmentShader: moonFragment,
    });
    const body = new THREE.Mesh(geometry, material);
    body.name = elements.name;
    frame.add(body);
    return { body, elements, longitude: index * .81 };
  });

  return {
    update(camera: THREE.Camera, time: number) {
      viewSun.copy(sunlight).transformDirection(camera.matrixWorldInverse);
      globe.rotation.y = -.28 + time * .021;
      gasMaterial.uniforms.uTime.value = time;
      for (const { body, elements, longitude } of moons) {
        const phase = elements.phase + time * elements.speed;
        const radius = elements.distance * (elements.name === 'Hyperion' ? 1 - .10 * Math.cos(phase) : 1);
        body.position.set(Math.cos(phase) * radius, 0, Math.sin(phase) * radius);
        if (elements.name === 'Hyperion') body.rotation.set(time * .125, time * .18, time * .075);
        else body.rotation.y = longitude - phase;
      }
    },
    disposeTextures() {
      disposed = true;
      textures.forEach((texture) => texture.dispose());
    },
  };
}
