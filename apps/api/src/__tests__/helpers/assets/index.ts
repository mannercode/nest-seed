import { Checksum } from '@mannercode/nest-common'
import { readFileSync } from 'fs'
import { join } from 'path'

export type TestAsset = {
    checksum: Checksum
    mimeType: string
    originalName: string
    filePath: string
    size: number
}

function loadAsset(filename: string, originalName: string, mimeType: string): TestAsset {
    const filePath = join(__dirname, filename)
    const buf = readFileSync(filePath)
    const size = buf.length
    const checksum = Checksum.fromBuffer(buf)

    return { checksum, mimeType, originalName, filePath, size }
}

export const testAssets = {
    image: loadAsset('image.file', 'image.png', 'image/png'),
    json: loadAsset('json.file', 'file.json', 'application/json'),
    small: loadAsset('small.file', 'small.txt', 'text/plain')
} as const
