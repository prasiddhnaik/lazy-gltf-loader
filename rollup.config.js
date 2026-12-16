const { nodeResolve } = require('@rollup/plugin-node-resolve')
const terser = require('@rollup/plugin-terser')
const pkg = require('./package.json')

// Applications supply Three. Only the standalone demo bundles its own copy.
module.exports = [
  {
    input: 'src/LazyGLTFLoader.js',
    external: ['three'],
    output: [
      { file: pkg.browser, format: 'umd', name: 'LazyGLTFLoader', globals: { three: 'THREE' } },
      { file: pkg.main, format: 'cjs' },
      { file: pkg.module, format: 'es' },
    ],
  },
  {
    input: 'examples/main.js',
    plugins: [nodeResolve(), terser({ maxWorkers: 1, format: { comments: false } })],
    output: { file: 'examples/main.min.js', format: 'iife' },
  },
]
