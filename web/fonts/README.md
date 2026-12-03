# 本地字体

所有字体均为官方仓库原始 WOFF2 可变字体，未修改字体内部数据，按 SIL Open Font License 1.1 随项目分发。

| 字体 | 用途 | 文件体积 |
|---|---|---|
| Source Han Sans CN（思源黑体简体中文子集） | 中文及相关标点 | 7,995,716 字节，约 7.63 MiB |
| Geist | 英文、数字 | 69,760 字节 |
| Geist Mono | 代码 | 71,596 字节 |

来源、固定上游提交、文件 SHA-256 见 `manifest.json`。思源黑体许可见 `SourceHanSans-LICENSE.txt`，Geist 两种字体的许可见 `Geist-OFL.txt`。

`web/fonts.css` 使用 `font-display: swap`，正文的字体顺序为 Geist、Source Han Sans CN、系统后备字体。字体请求仅发送到当前本地后端；代码字体在需要时由浏览器加载。

文件名含上游字体的 Git blob 标识，后端只公开明确列出的三个字体文件，并允许浏览器长期缓存。更新字体时同步修改文件名、`manifest.json`、`web/fonts.css`、`src/web/page-assets.ts` 及相关测试；不要用新字体覆盖旧缓存文件名。许可与清单文件不通过字体静态路由公开。
