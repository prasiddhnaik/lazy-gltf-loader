# lazy-gltf-loader

一个能让 GLTF 局部懒加载的 Loader

> 注: 适用于`THREE R129`，较老 THREE 版本可能需要从对应的 GLTFLoader 重新适配

## v2 按需加载节点和动画（实验版）

在仓库根目录运行 `bun run test`。需要 Bun、Node.js 和 tar。首次运行会安装
`v2/` 中锁定的依赖和 Playwright 的 Chromium 无头浏览器，然后执行类型检查、
模型验证、单元测试、浏览器测试、动画参考测试、压缩资源测试和独立应用安装验证。实验代码使用 Three.js r187，原有 r129 入口保持不变。
详见[第一阶段的性能数据](v2/results/stage-1.html)和[第二阶段的生命周期与动画验证](v2/results/stage-2.html)。

v2 的 ESM 入口位于 `v2/src/index.ts`。`detach` 暂时移除可选节点，重新加载会保留对象身份。
`release` 移除可选节点，释放不再共享的资源。再次加载会创建新对象。
这两个操作仅适用于 `exclude` 中的根节点。加载期间调用任一操作都会取消该节点的挂载。
单独取消一个调用者的 `signal` 不影响正在等待同一节点的其他调用者。

```ts
const controller = new AbortController()
const session = await createOpen(loader)(url, { exclude: ['Interior'] })
scene.add(session.scene)
await session.loadNode('Interior', { signal: controller.signal })
session.detach('Interior')
await session.loadNode('Interior')
session.release('Interior')
session.scene.removeFromParent()
session.dispose()
```

`getNodeById(index)` 按 glTF 原始索引查询已挂载的节点，不会触发下载。使用 `loadClip` 或 `loadClips` 按需加载动画。
请先挂载所有目标节点。释放节点后再次加载时，需重新获取动画片段。

在 `v2` 目录执行 `bun run package:local` 生成本地安装包。参阅[迁移指南](v2/migration.html)和[第四阶段验证报告](v2/results/stage-4/index.html)。
启动下方的本地服务后，访问 `/compression` 可以查看 Draco、Meshopt 和 KTX2 的分阶段请求与资源释放。

## v2 压缩角色与稳定性验证

在 `v2` 目录运行 `bun run hardening`，可执行完整的自动检查、压缩角色对比、循环释放和版本兼容性测试。
首次运行会下载并校验指定版本的 Khronos Fox 和 BrainStem 文件。启动本地服务后，访问 `/endurance`
切换场景并导出测试结果。参阅[第四阶段后续验证报告](v2/results/stage-4.5/index.html)。

## v2 本地性能验证

在仓库根目录执行 `bun run test` 后，进入 `v2` 目录运行 `bun run dashboard`，
打开终端显示的本机地址。第一次运行会下载并校验固定版本的 Khronos 示例文件。
选择内置模型，或用 “Your own files…” 导入 glTF 和对应的二进制、贴图文件。
也可以单独导入两个手动拆分的 GLB。自选文件保留在浏览器本地。

“Live comparison” 比较当前浏览器中的加载方式，不控制缓存或网速。
“Recorded runs” 展示独立测量的冷缓存和热缓存结果，可筛选并导出 JSON 或 CSV。
参见[性能验证报告、原始数据和复现方法](v2/results/stage-2.5/index.html)。

## DEMO

[DEMO 地址](https://deepkolos.github.io/lazy-gltf-loader/examples/index.html)

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/demo.gif"
  width="350"
  alt=""
/>

## 使用

```sh
> pnpm/npm i -S lazy-gltf-loader
```

详细接口说明请参考`types/lazy-gltf-loader.d.ts`

```js
import * as THREE from 'three';
import { LazyGLTFLoader } from 'lazy-gltf-loader';

const loader = new LazyGLTFLoader();

loader
  .loadAsync('./banzi+bag/banzi+bag.gltf', {
    include: ['FENDI_PAIZI', 'close-brown'],
  })
  .then(gltf => {
    console.log(gltf);

    gltf.parser
      .lazyNodes(['FENDI_PAIZI.001', 'close-red'])
      .then(([banziNode, closeNode]) => {
        console.log(banziNode, closeNode);
      });
  });

loader
  .loadAsync('./banzi2/banzi2.gltf', {
    exclude: ['FENDI_PAIZI'],
  })
  .then(gltf => {
    console.log(gltf);

    gltf.parser.lazyAnimation(name).then(animation => {
      console.log(animation);
    });
  });
```

## Blender 设置 mesh material texture 动画复用方法

> blender 有关联复制: ALT+D

> 合并 mesh(注: 使用了骨骼绑定+vertex group, 体积仍会翻倍)

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/docs/blender_share_mesh.jpg"
  width="300"
  alt=""
/>

> 合并 material

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/docs/blender_share_material.jpg"
  width="300"
  alt=""
/>

> 批量把 material 关联到节点

安装 [MaterialUtilities](https://github.com/ChrisHinde/MaterialUtilities/) 最新版（直接下载.zip），通过`Shift+Q`打开面板（如果左边 Shift 不好使，试试右边的）

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/docs/blender_link_material_to_node.jpg"
  width="300"
  alt=""
/>

> 材质独立化

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/docs/blender_unshare_texture.jpg"
  width="300"
  alt=""
/>

> 合并 texture

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/docs/blender_share_texture.jpg"
  width="300"
  alt=""
/>

> 动画独立化

<img
  src="https://raw.githubusercontent.com/deepkolos/lazy-gltf-loader/master/docs/blender_independent_animation.jpg"
  width="300"
  alt=""
/>

## TODO

0. 批量切换时候，全部加载完成后再挂载（done 新增 autoMount 选项，而 lazyNodes 的行为是加载完成再批量 mount，需要手动挂载，则需要通过 getLazyNodeParent 获取对应父节点
1. blender 的合并 texture 不完全，导出的 gltf 会多个相同 source(见 examples/banzi2/banzi2.gltf), sampler 的 texture，目前通过修改 texture cacheKey 实现合并
2. 增加按照节点拆分动画，可避免动画独立化导致冗余问题 done

## 已知问题

0. 动画有 samplers.output 冗余，input 复用的问题（已通过按照节点拆分动画解决

### [CHANGELOG](https://github.com/deepkolos/lazy-gltf-loader/blob/master/CHANGELOG.md)

# 赞助

如果项目对您有帮助或者有适配需求，欢迎打赏

<img src="https://upload-images.jianshu.io/upload_images/252050-d3d6bfdb1bb06ddd.png?imageMogr2/auto-orient/strip%7CimageView2/2/w/1240" alt="赞赏码" width="300">
