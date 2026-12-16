import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFGPUCompressedTexture } from 'gltf-gpu-compressed-texture';
import { LazyGLTFLoader } from '../src/LazyGLTFLoader.js';

const pouches = './gltf-tc/banzi2/banzi2.gltf';
const set = './banzi+bag/banzi+bag.gltf';
const first = 'FENDI_PAIZI';
const second = 'FENDI_PAIZI.001';

// Each view owns its camera and controls. Static views only draw on change.
function view(panel) {
  const canvas = panel.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputEncoding = THREE.sRGBEncoding;
  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight(0xffffff, 1.1);
  light.position.set(2, 3, 4);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8cbde, 1.25), light);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  camera.position.z = 1;
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  const draw = () => renderer.render(scene, camera);
  controls.addEventListener('change', draw);

  function resize() {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    draw();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  function frame(x, y, distance) {
    controls.target.set(x, y, 0);
    camera.position.set(x, y, distance);
    controls.update();
    draw();
  }
  return { scene, renderer, draw, frame };
}

function compressed(loader, renderer) {
  return loader.register(parser => new GLTFGPUCompressedTexture({
    parser, renderer, CompressedTexture: THREE.CompressedTexture,
  }));
}

async function pairs({ scene, renderer, draw, frame }, output, button) {
  const loader = compressed(new LazyGLTFLoader(), renderer);
  const models = await Promise.all([
    loader.loadAsync(pouches, { include: [first] }),
    loader.loadAsync(pouches, { exclude: [first] }),
  ]);
  const mixers = models.map((model, i) => {
    model.scene.position.x = i ? 0.116 : -0.116;
    scene.add(model.scene);
    return new THREE.AnimationMixer(model.scene);
  });
  function animation(i, variant) {
    return models[i].parser.lazyAnimation('an1_FENDI_PAIZI.00' + variant);
  }
  const clips = await Promise.all([animation(0, 0), animation(1, 1)]);
  clips.forEach((clip, i) => mixers[i].clipAction(clip).play());
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    for (const mixer of mixers) mixer.update(dt);
    draw();
  });
  frame(0.05, 0.01, 1.1);
  output.textContent = '2 of 4 pouches loaded';
  return async () => {
    const added = await Promise.all([
      models[0].parser.lazyNode(second, false),
      models[1].parser.lazyNode(first, false),
    ]);
    const extra = await Promise.all([animation(0, 1), animation(1, 0)]);
    // Place the second row outside the animated nodes' local transforms.
    added.forEach((node, i) => {
      const row = new THREE.Group();
      row.position.y = 0.25;
      row.add(node);
      models[i].scene.add(row);
      mixers[i].clipAction(extra[i]).play();
    });
    frame(0.05, 0.135, 1.35);
    output.textContent = '4 of 4 pouches loaded';
    button.textContent = 'Both pairs loaded';
    return true;
  };
}

async function variants({ scene, frame }, output) {
  const original = [first, 'close-brown'];
  const alternate = [second, 'close-red'];
  const model = await new LazyGLTFLoader().loadAsync(set, { include: original });
  scene.add(model.scene);
  frame(0.19, 0, 0.96);
  output.textContent = 'Blue pouch · Gold bag';
  let swapped = false;
  return async () => {
    const [a, b] = await Promise.all([original, alternate].map(names => model.parser.lazyNodes(names)));
    swapped = !swapped;
    for (const object of a) object.visible = !swapped;
    for (const object of b) object.visible = swapped;
    output.textContent = swapped ? 'Green pouch · Red bag' : 'Blue pouch · Gold bag';
  };
}

async function parts({ scene, frame }, output, button) {
  const model = await new LazyGLTFLoader().loadAsync(set, { childOfNodes: ['Group', 'Group.001'] });
  scene.add(model.scene);
  output.textContent = '0 of 2 parts loaded';
  let step = 0;
  return async () => {
    await model.parser.lazyNode([first, 'close-brown'][step]);
    step++;
    document.querySelector('#parts span').hidden = true;
    frame(step === 1 ? 0 : 0.19, 0, step === 1 ? 0.58 : 0.96);
    output.textContent = step + ' of 2 parts loaded';
    button.textContent = step === 1 ? 'Load bag' : 'Set complete';
    return step === 2;
  };
}

function textureCount(Loader) {
  return async ({ scene, renderer, frame }, output) => {
    const model = await compressed(new Loader(), renderer).loadAsync(pouches);
    const textures = await model.parser.getDependencies('texture');
    for (const node of model.scene.children) {
      node.position.x = node.userData.name === first ? -0.12 : 0.12;
    }
    scene.add(model.scene);
    frame(0, 0, 0.9);
    output.textContent = textures.length + ' entries · ' + new Set(textures).size + ' distinct textures';
  };
}

async function connect(id, setup) {
  const panel = document.getElementById(id);
  if (!panel) return;
  const output = panel.querySelector('output');
  const button = panel.querySelector('button');
  function report(error) {
    output.classList.add('error');
    output.textContent = error.message || 'Loading failed. Refresh to try again.';
  }
  try {
    const stage = view(panel);
    const next = await setup(stage, output, button);
    if (!next) return;
    button.disabled = false;
    button.onclick = async () => {
      button.disabled = true;
      output.classList.remove('error');
      output.textContent = 'Loading…';
      try {
        button.disabled = !!(await next());
        stage.draw();
      } catch (error) {
        report(error);
        button.disabled = false;
      }
    };
  } catch (error) {
    report(error);
  }
}

connect('pair', pairs);
connect('style', variants);
connect('parts', parts);
connect('stock', textureCount(GLTFLoader));
connect('patched', textureCount(LazyGLTFLoader));
