// Writes content/related.json: every published post with the TOP_K posts whose
// embeddings are closest to it. Runs after `hagaki generate`, whose article.json
// lists published posts only, so drafts are neither sent out nor published here.
// Embeddings are kept in git by content hash, so only new or edited posts reach
// the API; the ranking is recomputed on every build.
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { extractPlainText } from "@morinoparty/hagaki/search";
import { writeShareImages } from "./share-images.mjs";

const MODEL = "qwen/qwen3-embedding-8b";
const TOP_K = 5;
const OUTPUT = "content/related.json";
const EMBEDDINGS_OUTPUT = "content/embeddings.json";
// One <uuid>.json per post, committed by .github/workflows/deploy.yml.
// Outside content/, so it is not served.
const EMBEDDINGS = "embeddings";
const apiKey = process.env.OPENROUTER_API_KEY;

async function embed(input) {
    const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: MODEL, input, encoding_format: "float" }),
        signal: AbortSignal.timeout(60_000),
    });
    const json = await res.json();
    if (json.data?.length !== input.length) {
        throw new Error(`OpenRouter embeddings: ${res.status} ${json.error?.message ?? "missing embeddings"}`);
    }
    return json.data.sort((a, b) => a.index - b.index).map(({ embedding }) => embedding);
}

async function storedVector({ uuid, hash }) {
    const stored = JSON.parse(await readFile(`${EMBEDDINGS}/${uuid}.json`, "utf8").catch(() => "{}"));
    return stored.hash === hash ? stored.vector : null;
}

/** One line for the vector, so that a diff stays readable. */
const embeddingFile = ({ slug, title, hash }, vector) =>
    `{\n  "slug": ${JSON.stringify(slug)},\n  "title": ${JSON.stringify(title)},\n  "model": ${JSON.stringify(MODEL)},\n  "hash": "${hash}",\n  "vector": ${JSON.stringify(vector)}\n}\n`;

/**
 * Adds the vector of each post, asking the API only for texts it has not seen.
 * Returns null when some are missing and there is no API key.
 */
async function withVectors(posts) {
    const vectors = new Map();
    for (const post of posts) {
        const vector = await storedVector(post);
        if (vector) vectors.set(post.uuid, vector);
    }
    const missing = posts.filter(({ uuid }) => !vectors.has(uuid));
    if (missing.length > 0) {
        if (!apiKey) return null;
        const computed = await embed(missing.map(({ text }) => text));
        await mkdir(EMBEDDINGS, { recursive: true });
        for (const [i, post] of missing.entries()) {
            // Six decimals keep the scores and make the files half as large.
            const vector = computed[i].map((x) => Number(x.toFixed(6)));
            vectors.set(post.uuid, vector);
            await writeFile(`${EMBEDDINGS}/${post.uuid}.json`, embeddingFile(post, vector));
        }
    }
    // Deleted and unpublished posts.
    for (const file of await readdir(EMBEDDINGS).catch(() => [])) {
        if (!vectors.has(file.replace(/\.json$/, ""))) await rm(`${EMBEDDINGS}/${file}`);
    }
    console.info(`embeddings: ${missing.length} computed, ${posts.length - missing.length} reused`);
    return posts.map((post) => ({ ...post, vector: vectors.get(post.uuid) }));
}

async function readPost({ uuid, slug, title, thumbnail }) {
    const mdx = await readFile(`content/article/${uuid}/index.mdx`, "utf8");
    const body = mdx.replace(/^---\r?\n.*?\r?\n---\r?\n/s, "");
    const text = `${title}\n${extractPlainText(body)}`;
    return {
        uuid,
        slug,
        title,
        text,
        hash: createHash("sha256").update(`${MODEL}\n${text}`).digest("hex"),
        /** The post's thumbnail, or else the first image of the body. */
        imageId: thumbnail?.imageId ?? /<Image\b[^>]*\bimageId="([^"]+)"/.exec(body)?.[1] ?? null,
    };
}

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const cosine = (a, b) => dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));

/** Quantizes a float vector to signed int8 and encodes it as base64 for compact serving. */
function encodeInt8Base64(vector) {
    let maxAbs = 0;
    for (const x of vector) {
        const abs = Math.abs(x);
        if (abs > maxAbs) maxAbs = abs;
    }
    const scale = maxAbs > 0 ? 127 / maxAbs : 1;
    const buf = Buffer.allocUnsafe(vector.length);
    for (let i = 0; i < vector.length; i++) {
        buf.writeInt8(Math.max(-127, Math.min(127, Math.round(vector[i] * scale))), i);
    }
    return buf.toString("base64");
}

async function main() {
    const published = JSON.parse(await readFile("content/article.json", "utf8"));
    const readPosts = await Promise.all(published.map(readPost));
    await writeShareImages(readPosts);
    const posts = await withVectors(readPosts);
    if (!posts) {
        console.warn("related.json: left as committed (new posts need OPENROUTER_API_KEY)");
        return;
    }

    const related = Object.fromEntries(
        posts.map(({ uuid, slug, title, imageId, vector }) => [
            uuid,
            {
                slug,
                title,
                imageId,
                related: posts
                    .filter((other) => other.uuid !== uuid)
                    .map((other) => ({
                        uuid: other.uuid,
                        title: other.title,
                        score: Number(cosine(vector, other.vector).toFixed(4)),
                    }))
                    .sort((a, b) => b.score - a.score)
                    .slice(0, TOP_K),
            },
        ]),
    );

    await writeFile(OUTPUT, `${JSON.stringify(related, null, 2)}\n`);
    const dim = posts[0]?.vector.length ?? 0;
    const packed = {
        model: MODEL,
        encoding: "int8-base64",
        dim,
        items: Object.fromEntries(posts.map(({ uuid, vector }) => [uuid, encodeInt8Base64(vector)])),
    };
    await writeFile(EMBEDDINGS_OUTPUT, `${JSON.stringify(packed, null, 2)}\n`);
    console.info(`related.json: ${posts.length} posts`);
    console.info(`embeddings.json: ${posts.length} posts (dim=${dim})`);
}

await main();
