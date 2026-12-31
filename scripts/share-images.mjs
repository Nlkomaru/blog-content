// Writes content/article/<uuid>/og/<imageId>.jpg, the image for link previews:
// social networks do not reliably show AVIF, the format of the originals.
import { access, mkdir, rm } from "node:fs/promises";
import sharp from "sharp";

export async function writeShareImages(posts) {
    let written = 0;
    for (const { uuid, imageId } of posts) {
        const dir = `content/article/${uuid}/og`;
        await rm(dir, { recursive: true, force: true });
        if (!imageId) continue;
        const source = `content/article/${uuid}/assets/${imageId}.avif`;
        // A missing image must not block the deploy of every other post.
        if (!(await access(source).then(() => true, () => false))) {
            console.warn(`share images: ${source} does not exist`);
            continue;
        }
        await mkdir(dir, { recursive: true });
        await sharp(source)
            .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
            // JPEG has no transparency; without this it turns black.
            .flatten({ background: "#fff" })
            .jpeg({ quality: 85 })
            .toFile(`${dir}/${imageId}.jpg`);
        written++;
    }
    console.info(`share images: ${written} written`);
}
