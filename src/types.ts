export type Tool = 'move' | 'redline' | 'mask'

export type Point = {
  x: number
  y: number
  pressure: number
}

export type Stroke = {
  id: string
  role: 'redline' | 'mask'
  points: Point[]
}

export type Frame = {
  id: string
  number: number
  imageUrl: string
  filePath?: string
  parentId?: string
  instruction?: string
  createdAt: number
}

export type Reference = {
  id: string
  name: string
  url: string
  filePath?: string
  kind?: 'character' | 'location' | 'prop' | 'vehicle' | 'costume' | 'style'
  description?: string
}

export type Variant = {
  id: string
  label: string
  description: string
  imageUrl: string
  filePath?: string
}
