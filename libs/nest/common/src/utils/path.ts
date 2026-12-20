import fs from 'fs/promises'
import { tmpdir } from 'os'
import p from 'path'
import { Checksum } from './checksum.js'

export class PathUtil {
    static basename(path: string): string {
        return p.basename(path)
    }

    static dirname(path: string): string {
        return p.dirname(path)
    }

    static getAbsolute(src: string): string {
        return p.isAbsolute(src) ? src : p.resolve(src)
    }

    static join(...paths: string[]): string {
        return p.join(...paths)
    }

    static sep() {
        return p.sep
    }

    static async copy(sourcePath: string, destinationPath: string): Promise<void> {
        await fs.cp(sourcePath, destinationPath, { force: true, recursive: true })
    }

    static async createTempDirectory(): Promise<string> {
        return fs.mkdtemp(`${tmpdir()}${p.sep}`)
    }

    static async delete(path: string): Promise<void> {
        await fs.rm(path, { force: true, recursive: true })
    }

    static async exists(path: string): Promise<boolean> {
        return (await fs.stat(path, { throwIfNoEntry: false })) !== undefined
    }

    static async isDirectory(path: string): Promise<boolean> {
        const stats = await fs.stat(path)
        return stats.isDirectory()
    }

    static async isWritable(path: string): Promise<boolean> {
        try {
            await fs.access(path, fs.constants.W_OK)

            return true
        } catch {
            return false
        }
    }

    static async mkdir(targetDir: string): Promise<void> {
        await fs.mkdir(targetDir, { recursive: true })
    }

    static async move(sourcePath: string, destinationPath: string): Promise<void> {
        // 두 경로가 서로 다른 파일 시스템에 있으면 `rename`이 EXDEV로 실패한다.
        try {
            await fs.rename(sourcePath, destinationPath)
        } catch (error: unknown) {
            const exdev = (error as NodeJS.ErrnoException).code === 'EXDEV'
            if (!exdev) throw error

            // 대상 파일시스템에서 rename해야 기존 디렉터리와 합쳐지지 않는다.
            await using staging = await fs.mkdtempDisposable(
                p.join(p.dirname(destinationPath), '.move-')
            )
            const stagedPath = p.join(staging.path, 'entry')
            await fs.cp(sourcePath, stagedPath, {
                recursive: true,
                preserveTimestamps: true,
                verbatimSymlinks: true
            })
            await fs.rename(stagedPath, destinationPath)
            await this.delete(sourcePath)
        }
    }

    static async subdirs(parentDir: string): Promise<string[]> {
        const items = await fs.readdir(parentDir, { withFileTypes: true })
        return items
            .filter((item) => item.isDirectory())
            .map((item) => item.name)
            .sort((left, right) => left.localeCompare(right))
    }

    static async sameContents(firstFilePath: string, secondFilePath: string): Promise<boolean> {
        const [firstSize, secondSize] = await Promise.all([
            this.getSize(firstFilePath),
            this.getSize(secondFilePath)
        ])

        if (firstSize !== secondSize) return false

        const [firstChecksum, secondChecksum] = await Promise.all([
            Checksum.fromFile(firstFilePath),
            Checksum.fromFile(secondFilePath)
        ])

        return (
            firstChecksum.algorithm === secondChecksum.algorithm &&
            firstChecksum.base64 === secondChecksum.base64
        )
    }

    /** @deprecated sameContents를 사용한다. */
    static areEqual = PathUtil.sameContents

    static async getSize(filePath: string): Promise<number> {
        return (await fs.stat(filePath)).size
    }
}
