const path = require("path");
const fs = require("fs");
const webpack = require("webpack");
const { EsbuildPlugin } = require("esbuild-loader");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
const CopyPlugin = require("copy-webpack-plugin");
const pluginManifest = require("./plugin.json");

const packageImagePatterns = [
    ["icon", "icon.png"],
    ["preview", "preview.png"],
].flatMap(([field, legacyName]) => {
    const fileName = pluginManifest[field] || (fs.existsSync(legacyName) ? legacyName : "");
    return fileName ? [{ from: fileName, to: "./dist/" }] : [];
});

module.exports = (env, argv) => {
    const production = argv.mode === "production";
    const plugins = [
        new MiniCssExtractPlugin({
            filename: production ? "dist/index.css" : "index.css",
        }),
        new webpack.IgnorePlugin({
            resourceRegExp: /^node:/,
        }),
    ];

    if (production) {
        if (fs.existsSync("LICENSE")) {
            plugins.push(
                new webpack.BannerPlugin({
                    banner: () => {
                        return fs.readFileSync("LICENSE").toString();
                    },
                }),
            );
        }
        plugins.push(
            new CopyPlugin({
                patterns: [
                    ...packageImagePatterns,
                    { from: "README*.md", to: "./dist/" },
                    { from: "plugin.json", to: "./dist/" },
                    { from: "src/i18n/", to: "./dist/i18n/" },
                    { from: "src/i18n/", to: "./i18n/" },
                    { from: "src/assets/oido/oido.wasm", to: "./dist/oido/oido.wasm" },
                    { from: "src/assets/oido/models/", to: "./dist/oido/models/" },
                    { from: "src/assets/freehand/", to: "./dist/freehand/" },
                ],
            }),
        );
    } else {
        plugins.push(
            new CopyPlugin({
                patterns: [
                    { from: "src/i18n/", to: "./i18n/" },
                    { from: "src/assets/oido/oido.wasm", to: "./oido/oido.wasm" },
                    { from: "src/assets/oido/models/", to: "./oido/models/" },
                    { from: "src/assets/freehand/", to: "./freehand/" },
                ],
            }),
        );
    }

    const mainConfig = {
        mode: argv.mode || "development",
        watch: !production,
        devtool: production ? false : "eval-source-map",
        output: {
            filename: "[name].js",
            path: path.resolve(__dirname),
            libraryTarget: "commonjs2",
            library: {
                type: "commonjs2",
            },
        },
        externals: {
            siyuan: "siyuan",
        },
        entry: {
            [production ? "dist/index" : "index"]: "./src/index.ts",
        },
        optimization: {
            minimize: production,
            minimizer: [
                new EsbuildPlugin(),
            ],
        },
        resolve: {
            extensions: [".ts", ".scss", ".js", ".json", ".md"],
        },
        module: {
            rules: [
                {
                    test: /\.ts(x?)$/,
                    include: [path.resolve(__dirname, "src")],
                    use: [
                        {
                            loader: "esbuild-loader",
                            options: {
                                target: "es2020",
                            },
                        },
                    ],
                },
                {
                    test: /\.md$/,
                    type: "asset/source",
                },
                {
                    test: /\.scss$/,
                    include: [path.resolve(__dirname, "src")],
                    use: [
                        MiniCssExtractPlugin.loader,
                        {
                            loader: "css-loader",
                        },
                        {
                            loader: "sass-loader",
                        },
                    ],
                },
            ],
        },
        plugins,
    };

    const threeRuntimeConfig = {
        mode: argv.mode || "development",
        watch: !production,
        devtool: false,
        entry: {
            [production ? "dist/visuals/three.bundle" : "visuals/three.bundle"]: "./src/visuals/three-entry.ts",
        },
        output: {
            filename: "[name].js",
            path: path.resolve(__dirname),
            iife: true,
        },
        optimization: {
            minimize: production,
            minimizer: [new EsbuildPlugin()],
        },
        resolve: {
            extensions: [".ts", ".js"],
        },
        module: {
            rules: [
                {
                    test: /\.ts$/,
                    include: [path.resolve(__dirname, "src")],
                    use: [
                        {
                            loader: "esbuild-loader",
                            options: {
                                target: "es2020",
                            },
                        },
                    ],
                },
            ],
        },
    };

    return [mainConfig, threeRuntimeConfig];
};
