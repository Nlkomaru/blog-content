// Writes content/related.json: every published post with the TOP_K posts whose
// embeddings are closest to it. Runs after `hagaki generate`, whose article.json
// lists published posts only, so drafts are neither sent out nor published here.
// Embeddings are cached by content, so only new or edited posts reach the API;
// the ranking is recomputed on every build.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { extractPlainText } from "@morinoparty/hagaki/search";

const MODEL = "qwen/qwen3-embedding-8b";
const TOP_K = 5;
const OUTPUT = "content/related.json";
// Kept between CI runs by .github/workflows/deploy.yml.
const CACHE_DIR = ".cache";
const CACHE = `${CACHE_DIR}/embeddings.json`;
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

/** Adds the vector of each post, asking the API only for texts it has not seen. */
async function withVectors(posts) {
    const cached = JSON.parse(await readFile(CACHE, "utf8").catch(() => "{}"));
    const missing = posts.filter(({ hash }) => !cached[hash]);
    if (missing.length > 0) {
        const vectors = await embed(missing.map(({ text }) => text));
        missing.forEach(({ hash }, i) => {
            cached[hash] = vectors[i];
        });
        await mkdir(CACHE_DIR, { recursive: true });
        // Only the current posts are written back, which drops outdated vectors.
        await writeFile(CACHE, JSON.stringify(Object.fromEntries(posts.map(({ hash }) => [hash, cached[hash]]))));
    }
    console.info(`embeddings: ${missing.length} computed, ${posts.length - missing.length} cached`);
    return posts.map((post) => ({ ...post, vector: cached[post.hash] }));
}

async function readPost({ uuid, slug, title }) {
    const mdx = await readFile(`content/article/${uuid}/index.mdx`, "utf8");
    const body = mdx.replace(/^---\r?\n.*?\r?\n---\r?\n/s, "");
    const text = `${title}\n${extractPlainText(body)}`;
    return {
        uuid,
        slug,
        title,
        text,
        hash: createHash("sha256").update(`${MODEL}\n${text}`).digest("hex"),
        /** First image of the body, shown as the post's thumbnail. */
        imageId: /<Image\b[^>]*\bimageId="([^"]+)"/.exec(body)?.[1] ?? null,
    };
}

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const cosine = (a, b) => dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));

async function main() {
    // Pull requests and local builds have no key; the blog then shows no related posts.
    if (!apiKey) {
        await rm(OUTPUT, { force: true });
        console.warn("related.json: skipped (OPENROUTER_API_KEY is not set)");
        return;
    }

    const published = JSON.parse(await readFile("content/article.json", "utf8"));
    const posts = await withVectors(await Promise.all(published.map(readPost)));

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
                        score: Number(cosine(vector, other.vector).toFixed(4)),
                    }))
                    .sort((a, b) => b.score - a.score)
                    .slice(0, TOP_K),
            },
        ]),
    );

    await writeFile(OUTPUT, `${JSON.stringify(related, null, 2)}\n`);
    console.info(`related.json: ${posts.length} posts`);
}

await main();
