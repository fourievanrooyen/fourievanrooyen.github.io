import * as THREE from 'three';
import { createNebula } from './nebula';
import { createPlanetSystem } from './planet-system';

interface Meteor {
  line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  age: number;
  life: number;
}

const seededRandom = (seed: number) => {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
};

export function initSpaceScene(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('[data-space-canvas]');
  if (!canvas) return { destroy() {} };

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced';
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const saveData = Boolean(connection?.saveData);
  if (reduced || saveData) {
    root.dataset.quality = 'static';
    return { destroy() {} };
  }

  const mobile = matchMedia('(max-width: 720px)').matches || (navigator.hardwareConcurrency || 8) <= 4;
  const random = seededRandom(20260709);
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: !mobile, alpha: true, powerPreference: 'high-performance' });
  } catch {
    root.dataset.quality = 'static';
    return { destroy() {} };
  }

  root.dataset.quality = mobile ? 'mobile' : 'full';
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x02050b, mobile ? 0.019 : 0.015);
  const camera = new THREE.PerspectiveCamera(56, 1, 0.1, 180);
  const cameraRig = new THREE.Group();
  cameraRig.add(camera);
  scene.add(cameraRig);

  renderer.setClearColor(0x02050b, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  const orbitCenter = new THREE.Vector3(1.2, -.2, -17.2);
  const sunlight = new THREE.Vector3(-.56, .31, .76).normalize();
  const nebula = createNebula(scene, renderer, mobile, orbitCenter, seededRandom(20261210), sunlight);

  const planets = createPlanetSystem(scene, renderer, mobile, sunlight);

  const orbitPosition = new THREE.Vector3();
  const orbitLook = new THREE.Vector3();
  const orbitRadius = mobile ? 16.5 : 18.5;

  let scrollTarget = 0;
  let scrollSmooth = 0;
  const updateScroll = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    scrollTarget = max > 0 ? THREE.MathUtils.clamp(scrollY / max, 0, 1) : 0;
  };
  updateScroll();
  scrollSmooth = scrollTarget;
  addEventListener('scroll', updateScroll, { passive: true });

  const meteors: Meteor[] = [];
  let nextMeteor = 4 + random() * 4;
  const spawnMeteor = () => {
    if (meteors.length >= 2) return;
    const origin = new THREE.Vector3(-8 + random() * 16, 4 + random() * 4, -10 - random() * 18);
    const direction = new THREE.Vector3(4 + random() * 4, -2.5 - random() * 2, 1.5).normalize();
    const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), direction.clone().multiplyScalar(-1.8)]);
    const material = new THREE.LineBasicMaterial({ color: random() > .55 ? 0x7ad7ff : 0xf4a340, transparent: true, opacity: .85, blending: THREE.AdditiveBlending });
    const line = new THREE.Line(geometry, material); line.position.copy(origin); scene.add(line);
    meteors.push({ line, origin, direction, age: 0, life: .9 + random() * .5 });
  };

  let width = 0, height = 0;
  const resize = () => {
    width = innerWidth; height = innerHeight;
    camera.aspect = width / Math.max(1, height); camera.updateProjectionMatrix();
    const pixelBudget = Math.sqrt(2_000_000 / Math.max(1, width * height));
    const ratio = Math.min(devicePixelRatio, mobile ? 1 : 1.35, pixelBudget);
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    nebula.resize(width, height);
    updateScroll();
  };
  resize(); addEventListener('resize', resize, { passive: true });

  let running = !document.hidden;
  let frameId = 0;
  let last = performance.now();
  let elapsed = 0;
  const tick = (now: number) => {
    frameId = requestAnimationFrame(tick);
    if (!running) return;
    const frameSeconds = (now - last) / 1000;
    const scrollError = scrollTarget - scrollSmooth;
    const orbiting = Math.abs(scrollError) > .00008;
    // Render on every display frame during the orbit; ambient motion can update more slowly.
    if (!orbiting && frameSeconds < .030) return;
    const delta = Math.min(.05, frameSeconds);
    last = now;
    elapsed += delta;
    scrollSmooth = orbiting ? scrollSmooth + scrollError * (1 - Math.exp(-frameSeconds * 10)) : scrollTarget;

    const orbitAngle = scrollSmooth * Math.PI * 2;
    orbitPosition.set(
      orbitCenter.x + Math.sin(orbitAngle) * orbitRadius,
      orbitCenter.y + 1.6 + Math.sin(orbitAngle * 2 - .45) * 2.25,
      orbitCenter.z + Math.cos(orbitAngle) * orbitRadius,
    );
    orbitLook.set(
      orbitCenter.x + 2.2 + Math.sin(orbitAngle * .5) * 1.1,
      orbitCenter.y + Math.cos(orbitAngle * 2) * .45,
      orbitCenter.z,
    );
    cameraRig.position.copy(orbitPosition);
    camera.lookAt(orbitLook);
    camera.updateWorldMatrix(true, false);
    planets.update(camera, elapsed);

    nextMeteor -= delta;
    if (nextMeteor <= 0) { spawnMeteor(); nextMeteor = 6 + random() * 8; }
    for (let index = meteors.length - 1; index >= 0; index -= 1) {
      const meteor = meteors[index]; meteor.age += delta;
      meteor.line.position.copy(meteor.origin).addScaledVector(meteor.direction, meteor.age * 13);
      meteor.line.material.opacity = .85 * Math.max(0, 1 - meteor.age / meteor.life);
      if (meteor.age >= meteor.life) { scene.remove(meteor.line); meteor.line.geometry.dispose(); meteor.line.material.dispose(); meteors.splice(index, 1); }
    }
    nebula.render(camera);
    renderer.render(scene, camera);
  };

  const visibility = () => { running = !document.hidden; last = performance.now(); };
  document.addEventListener('visibilitychange', visibility);
  const observer = new IntersectionObserver(([entry]) => { running = Boolean(entry?.isIntersecting) && !document.hidden; last = performance.now(); }, { threshold: 0 });
  observer.observe(root);
  const onContextLost = (event: Event) => { event.preventDefault(); running = false; root.classList.remove('is-ready'); root.dataset.quality = 'static'; };
  const onContextRestored = () => {
    nebula.invalidate();
    running = true;
    last = performance.now();
    root.dataset.quality = mobile ? 'mobile' : 'full';
    root.classList.add('is-ready');
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);
  root.classList.add('is-ready');
  frameId = requestAnimationFrame(tick);

  const disposeScene = () => {
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      mesh.geometry?.dispose?.();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((item) => item.dispose()); else material?.dispose?.();
    });
  };
  return {
    destroy() {
      cancelAnimationFrame(frameId); observer.disconnect();
      removeEventListener('scroll', updateScroll); removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', visibility);
      canvas.removeEventListener('webglcontextlost', onContextLost); canvas.removeEventListener('webglcontextrestored', onContextRestored);
      nebula.dispose();
      planets.disposeTextures();
      disposeScene(); renderer.dispose();
    },
  };
}
