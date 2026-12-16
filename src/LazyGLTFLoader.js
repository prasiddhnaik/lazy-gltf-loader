import { Matrix4, Skeleton, Group } from 'three';
import {
  GLTFLoader,
  GLTFParser,
  assignExtrasToUserData,
  addUnknownExtensionsToUserData,
} from './GLTFLoader.js';

export class LazyGLTFLoader extends GLTFLoader {
  parse(data, path, onLoad, onError, Parser, cfg) {
    super.parse(data, path, onLoad, onError, LazyGLTFParser, cfg);
  }
}

export class LazyGLTFParser extends GLTFParser {
  constructor(json, options) {
    super(json, options);

    const { include, exclude, childOfNodes } = options.parserCfg || {};
    this.lazyCfg = {
      include: include || [],
      exclude: exclude || [],
      childOfNodes: childOfNodes || [],
    };
    this.lazyLoadFns = new Map();
    this.lazyGLTFAnimations = [];
    this.nameIndexes = new Map();
    this.disposed = false;
  }

  splitAnimationByParent(parentNodeName) {
    const { nodes, animations = [] } = this.json;
    const root = this.getIndexOf(parentNodeName);
    if (root === undefined) return [];

    const subtree = new Set([root]);
    for (const id of subtree) {
      for (const child of nodes[id].children || []) subtree.add(child);
    }

    return animations.map(animation => ({
      ...animation,
      name: animation.name + '-' + parentNodeName,
      channels: animation.channels.filter(({ target }) => subtree.has(target.node)),
    }));
  }

  generateLazyAnimation() {
    const { nodes = [], scenes = [], animations } = this.json;
    if (!animations?.length) return;

    const { include, exclude, childOfNodes } = this.lazyCfg;
    const selected = new Set([...include, ...exclude]);
    const variants = new Set();
    for (const parent of nodes) {
      const children = parent.children || [];
      const match = children.some(id => selected.has(nodes[id].name));
      if (match) variants.add(parent.name);
      if (match || childOfNodes.includes(parent.name)) {
        for (const id of children) variants.add(nodes[id].name);
      }
    }
    for (const scene of scenes) {
      if (!childOfNodes.includes(scene.name)) continue;
      for (const id of scene.nodes || []) variants.add(nodes[id].name);
    }
    const extra = [];
    for (const name of variants) {
      if (name !== undefined) extra.push(...this.splitAnimationByParent(name));
    }
    animations.push(...extra);
  }

  getIndexOf(name, type = 'nodes') {
    if (!this.nameIndexes.has(type)) {
      const index = new Map();
      (this.json[type] || []).forEach((def, id) => {
        if (def.name !== undefined && !index.has(def.name)) index.set(def.name, id);
      });
      this.nameIndexes.set(type, index);
    }
    return this.nameIndexes.get(type).get(name);
  }

  generateSceneName() {
    for (let i = 0; i < this.json.scenes.length; i++) {
      const sceneDef = this.json.scenes[i];
      sceneDef.name = sceneDef.name || 'Scene_' + i;
    }
  }

  // overwrite
  parse(onLoad, onError) {
    const { include, exclude, childOfNodes } = this.lazyCfg;
    if (!include.length && !exclude.length && !childOfNodes.length)
      return super.parse(onLoad, onError);

    const parser = this;
    const json = this.json;
    const extensions = this.extensions;

    // Clear the loader cache
    this.cache.removeAll();

    this.generateSceneName();
    this.generateLazyAnimation();

    // Mark the special nodes/meshes in json for efficient parse
    this._invokeAll(function (ext) {
      return ext._markDefs && ext._markDefs();
    });

    Promise.all(
      this._invokeAll(function (ext) {
        return ext.beforeRoot && ext.beforeRoot();
      }),
    )
      .then(function () {
        return Promise.all([
          parser.getDependencies('scene'),
          parser.getDependencies('camera'),
        ]);
      })
      .then(function (dependencies) {
        const result = {
          scene: dependencies[0][json.scene || 0],
          scenes: dependencies[0],
          cameras: dependencies[1],
          animations: parser.lazyGLTFAnimations,
          asset: json.asset,
          parser: parser,
          userData: {},
        };

        addUnknownExtensionsToUserData(extensions, result, json);

        assignExtrasToUserData(result, json);

        return Promise.all(
          parser._invokeAll(function (ext) {
            return ext.afterRoot && ext.afterRoot(result);
          }),
        ).then(function () {
          onLoad(result);
        });
      })
      .catch(onError);
  }

  loadScene(sceneIndex) {
    const json = this.json;
    const extensions = this.extensions;
    const sceneDef = this.json.scenes[sceneIndex];
    const parser = this;

    // Loader returns Group, not Scene.
    // See: https://github.com/mrdoob/three.js/issues/18342#issuecomment-578981172
    const scene = new Group();
    if (sceneDef.name) scene.name = parser.createUniqueName(sceneDef.name);

    assignExtrasToUserData(scene, sceneDef);

    if (sceneDef.extensions)
      addUnknownExtensionsToUserData(extensions, scene, sceneDef);

    const pending = [];

    if (sceneDef.nodes)
      buildNodeChild(pending, sceneDef.nodes, scene, json, parser, sceneDef);

    return Promise.all(pending).then(function () {
      return scene;
    });
  }

  // api
  getLazyNodeParent(name) {
    const action = this.lazyLoadFns.get(name);
    return action ? action.parent : null;
  }

  async lazyNode(name, autoMount = true) {
    const action = this.lazyLoadFns.get(name);
    if (!action) throw new Error('Unknown lazy node: ' + name);
    const node = await action.load();
    if (this.disposed) throw new Error('Parser disposed');
    if (autoMount && node.parent !== action.parent) action.parent.add(node);
    return node;
  }

  async lazyNodes(names, autoMount = true) {
    const nodes = await Promise.all(names.map(name => this.lazyNode(name, false)));
    if (this.disposed) throw new Error('Parser disposed');
    if (autoMount) {
      nodes.forEach((node, i) => {
        const parent = this.lazyLoadFns.get(names[i]).parent;
        if (node.parent !== parent) parent.add(node);
      });
    }
    return nodes;
  }

  async lazyAnimation(name) {
    if (this.disposed) throw new Error('Parser disposed');
    const index = this.getIndexOf(name, 'animations');
    if (index === undefined) throw new Error('Unknown animation: ' + name);
    const clip = await this.getDependency('animation', index);
    if (this.disposed) throw new Error('Parser disposed');
    if (!this.lazyGLTFAnimations.includes(clip)) this.lazyGLTFAnimations.push(clip);
    return clip;
  }

  lazyAnimations(names) {
    return Promise.all(names.map(name => this.lazyAnimation(name)));
  }

  dispose() {
    this.disposed = true;
    this.lazyLoadFns.clear();
    this.lazyGLTFAnimations.length = 0;
    this.nameIndexes.clear();
  }
}

function buildNodeHierarchy(nodeId, parentObject, json, parser, lazy) {
  const nodeDef = json.nodes[nodeId];

  return parser
    .getDependency('node', nodeId)
    .then(function (node) {
      if (nodeDef.skin === undefined) return node;

      // build skeleton here as well
      let skinEntry;

      return parser
        .getDependency('skin', nodeDef.skin)
        .then(function (skin) {
          skinEntry = skin;

          const pendingJoints = [];

          for (let i = 0, il = skinEntry.joints.length; i < il; i++) {
            pendingJoints.push(
              parser.getDependency('node', skinEntry.joints[i]),
            );
          }

          return Promise.all(pendingJoints);
        })
        .then(function (jointNodes) {
          node.traverse(function (mesh) {
            if (!mesh.isMesh) return;

            const bones = [];
            const boneInverses = [];

            for (let j = 0, jl = jointNodes.length; j < jl; j++) {
              const jointNode = jointNodes[j];

              if (jointNode) {
                bones.push(jointNode);

                const mat = new Matrix4();

                if (skinEntry.inverseBindMatrices !== undefined) {
                  mat.fromArray(skinEntry.inverseBindMatrices.array, j * 16);
                }

                boneInverses.push(mat);
              } else {
                console.warn(
                  'THREE.GLTFLoader: Joint "%s" could not be found.',
                  skinEntry.joints[j],
                );
              }
            }

            mesh.bind(new Skeleton(bones, boneInverses), mesh.matrixWorld);
          });

          return node;
        });
    })
    .then(function (node) {
      if (!lazy && node.parent !== parentObject) parentObject.add(node);

      const pending = [];

      if (nodeDef.children)
        buildNodeChild(pending, nodeDef.children, node, json, parser, nodeDef);

      return Promise.all(pending).then(() => node);
    });
}

function buildNodeChild(pending, children, parent, json, parser, parentDef) {
  const { include, exclude, childOfNodes } = parser.lazyCfg;
  const [includeMatched, excludeMatched] = children.reduce((acc, curr) => {
    acc[0] = acc[0] || include.includes(json.nodes[curr].name);
    acc[1] = acc[1] || exclude.includes(json.nodes[curr].name);
    return acc;
  }, []);

  const oneOfChildOfNodes = childOfNodes.includes(parentDef.name);

  for (let i = 0, il = children.length; i < il; i++) {
    const childNodeId = children[i];
    const childDef = json.nodes[childNodeId];
    const included = include.includes(childDef.name);
    const excluded = exclude.includes(childDef.name);

    // Include is a sibling allowlist and takes precedence over exclude.
    if (!oneOfChildOfNodes && (includeMatched ? included : !excluded)) {
      const promise = buildNodeHierarchy(childNodeId, parent, json, parser);
      pending.push(promise);

      if (includeMatched || excludeMatched)
        parser.lazyLoadFns.set(childDef.name, { parent, load: () => promise });
    } else {
      const action = {
        parent,
        load() {
          if (!action.promise) {
            action.promise = buildNodeHierarchy(childNodeId, parent, json, parser, true);
            action.promise.catch(() => { action.promise = undefined; });
          }
          return action.promise;
        },
      };
      parser.lazyLoadFns.set(childDef.name, action);
    }
  }
}
