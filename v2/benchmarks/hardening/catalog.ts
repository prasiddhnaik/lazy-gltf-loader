export interface Fixture {
  label: string
  url: string
  branch: string
  node: number
  animated: boolean
}

export const combined: Fixture = {
  label:'Combined vehicle', url:'/extensions/fixtures/combined/vehicle.gltf',
  branch:'Interior', node:2, animated:false,
}

export const fixtures = {
  fox:{label:'Fox',url:'/characters/fox/fox.gltf',branch:'fox',node:1,animated:true},
  brainstem:{label:'BrainStem · mesh',url:'/characters/brainstem/brainstem.gltf',branch:'Body',node:1,animated:true},
  whole:{label:'BrainStem · full rig',url:'/characters/brainstem/brainstem.gltf',branch:'BrainStem',node:0,animated:true},
  combined,
} satisfies Record<string,Fixture>
export type Model = keyof typeof fixtures
