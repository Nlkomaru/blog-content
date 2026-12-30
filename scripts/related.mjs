// Writes content/related.json: for every published post, the TOP_K posts whose
// embeddings are closest to it. Runs after `hagaki generate`, whose article.json
// lists published posts only, so drafts are neither sent out nor published here.
import { readFile, rm, writeFile } from "node:fs/promises";
import { extractPlainText } from "@morinoparty/hagaki/search";

const TOP_K = 5;
const OUTPUT = "content/related.json";
const apiKey = process.env.OPENROUTER_API_KEY;

async function embed(input) {
    const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "qwen/qwen3-embedding-8b", input, encoding_format: "float" }),
        signal: AbortSignal.timeout(60_000),
    });
    const json = await res.json();
    if (json.data?.length !== input.length) {
        throw new Error(`OpenRouter embeddings: ${res.status} ${json.error?.message ?? "missing embeddings"}`);
    }
    return json.data.sort((a, b) => a.index - b.index).map(({ embedding }) => embedding);
}

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
const cosine = (a, b) => dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b));

async function readPostText({ uuid, title }) {
    const mdx = await readFile(`content/article/${uuid}/index.mdx`, "utf8");
    const body = mdx.replace(/^---\r?\n.*?\r?\n---\r?\n/s, "");
    return `${title}\n${extractPlainText(body)}`;
}

async function main() {
    // Pull requests and local builds have no key; the blog then shows no related posts.
    if (!apiKey) {
        await rm(OUTPUT, { force: true });
        console.warn("related.json: skipped (OPENROUTER_API_KEY is not set)");
        return;
    }

    const posts = JSON.parse(await readFile("content/article.json", "utf8"));
    // The API rejects an empty input.
    const vectors = posts.length > 0 ? await embed(await Promise.all(posts.map(readPostText))) : [];

    const related = Object.fromEntries(
        posts.map((post, i) => [
            post.uuid,
            posts
                .map(({ slug, title }, j) => ({
                    slug,
                    title,
                    score: Number(cosine(vectors[i], vectors[j]).toFixed(4)),
                }))
                .filter((_, j) => j !== i)
                .sort((a, b) => b.score - a.score)
                .slice(0, TOP_K),
        ]),
    );

    await writeFile(OUTPUT, `${JSON.stringify(related, null, 2)}\n`);
    console.info(`related.json: ${posts.length} posts`);
}

await main();
