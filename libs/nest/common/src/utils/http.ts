export class HttpUtil {
    static buildContentDisposition(filename: string): string {
        const asciiFallbackRaw = filename
            .trim()
            .replace(/[/\\?%*:|"<>]/g, '-')
            .replace(/[^\x20-\x7E]/g, '_')
        const asciiFallback = asciiFallbackRaw.length > 0 ? asciiFallbackRaw : 'file'

        // RFC 8187에 맞춰 encodeURIComponent가 남긴 `'()*`도 인코딩한다.
        const utf8Star = encodeURIComponent(filename).replace(
            /['()*]/g,
            (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
        )

        return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${utf8Star}`
    }
}
