import {build, context} from "esbuild";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");

const staticFiles = ["plugin.json", "icon.png", "index.css", "README.md", "README.zh-CN.md"];
const i18nDir = path.join(root, "src", "i18n");

const copyStatic = () => {
    fs.mkdirSync(path.join(dist, "i18n"), {recursive: true});
    for (const file of staticFiles) {
        const from = path.join(root, file);
        if (fs.existsSync(from)) {
            fs.copyFileSync(from, path.join(dist, file));
        }
    }
    if (fs.existsSync(i18nDir)) {
        for (const file of fs.readdirSync(i18nDir)) {
            if (file.endsWith(".json")) {
                fs.copyFileSync(path.join(i18nDir, file), path.join(dist, "i18n", file));
            }
        }
        // Legacy underscore language aliases so older kernels resolve them too.
        const alias = (from, to) => {
            const source = path.join(dist, "i18n", from);
            if (fs.existsSync(source)) {
                fs.copyFileSync(source, path.join(dist, "i18n", to));
            }
        };
        alias("zh-CN.json", "zh_CN.json");
        alias("en.json", "en_US.json");
    }
    console.log("dist/ ready — copy it to <workspace>/data/plugins/quick-plugin-switcher/");
};

const options = {
    entryPoints: [path.join(root, "src", "index.ts")],
    outfile: path.join(dist, "index.js"),
    bundle: true,
    format: "cjs",
    target: "es2020",
    external: ["siyuan"],
    charset: "utf8",
    logLevel: "info",
    sourcemap: process.argv.includes("--watch") ? "inline" : false,
};

if (process.argv.includes("--watch")) {
    const ctx = await context(options);
    await ctx.watch();
    copyStatic();
    console.log("watching for changes...");
} else {
    await build(options);
    copyStatic();
}
