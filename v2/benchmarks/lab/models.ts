export const directory = 'output/lab-assets'
export const models = [
  ['vehicle', 'Vehicle control', 'Interior'],
  ['CesiumMilkTruck', 'Milk truck', 'WheelSet'],
  ['ToyCar', 'Toy car', 'Fabric'],
  ['AntiqueCamera', 'Antique camera', 'tripod'],
].map(([id, label, optional]) => {
  const path = '/assets/' + id + '/'
  return { id, label, optional, url: path + 'scene.gltf', base: path + 'base.glb', detail: path + 'detail.glb' }
})
