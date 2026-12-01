# Songlist Studio

浏览器本地的 Arcaea 自制曲目表（songlist）管理器：导入主表或整个 zip 谱面包、追加子表、搜索、排序、编辑单曲或完整 JSON、删除、撤销、详细检查，最后导出修改版。所有文件只在本机浏览器里处理，不会上传。

在线使用：<https://songlist.th1056.me/>

## 使用

1. **导入主 songlist**：点击按钮或直接把文件拖进页面。支持无扩展名的 songlist、JSON，以及整个 zip 谱面包（自动找出其中名为 `songlist` / `songlist.json` 的文件，多个时让你选择）。“下载初始文件”始终返回原始字节。
2. **追加子表**：可多选、反复追加，也可以拖入。支持 songs 对象、曲目数组、单曲对象、多个曲目片段 `{…},{…}` 以及片段末尾的逗号。重复 ID 忽略大小写，跳过并报告。
3. **编辑**：点击曲名编辑单曲 JSON，或点击“编辑完整表”，修改后“应用并检查”（Ctrl+S）。可多选删除，撤销最近 30 次操作。
4. **排序**：选择排序方式（ID、曲名、艺术家、曲包、日期、bpm_base）后点击“按此排序”，或勾选曲目用“上移 / 下移”（Alt+↑/↓）微调。导出时按当前顺序写入，排序也能撤销。
5. **检查**：区分错误和提醒，每条结果都有“定位”按钮，点击后打开对应曲目并在编辑区选中出问题的字段。JSON 语法错误的弹窗里可以“在编辑区定位”。错误会暂停导出，提醒由你人工确认。
6. **导出**：文件名为 `主songlist<本地时间>导出版`，放进游戏时改名为 `songlist`。

页面不会自动保存。有未下载的修改时，刷新或关闭页面会弹出确认。单个 songlist 限制 20 MB；文本支持 UTF-8、带 BOM 的 UTF-16、GB18030。

### 快捷键

| 按键 | 作用 |
|---|---|
| Ctrl+S | 应用 JSON 编辑区 |
| Ctrl+Z | 撤销曲目表操作（编辑区内仍是文本撤销） |
| / | 聚焦搜索框，Esc 清空 |
| Delete | 删除所选曲目 |
| Alt+↑ / Alt+↓ | 上移 / 下移所选曲目 |

### 资源检查

导入 zip 谱面包时自动用包内文件做资源检查；也可以“选择资源文件夹”（项目根目录、Charts 或 songs 文件夹都行）。曲目目录按 id 在任意层级查找，检查 base.ogg / base.jpg / base_256.jpg、正等级难度的 AFF、背景图（bg 目录或曲目目录内）以及空文件。不检测音频时长、AFF 语法或游戏运行兼容性。

### 语法提示

自写的严格解析器给出文件名、行列号、附近原文、定位箭头、可能原因和修改建议；拒绝重复键、非法数字和超出 JavaScript 安全整数范围的值，保留 Unicode 和未知字段。

## 文件结构

| 文件 | 内容 |
|---|---|
| `index.html` | 页面结构 |
| `style.css` | 样式 |
| `core.js` | 纯逻辑：严格 JSON 解析、合并、字段与资源检查、排序、zip 读取（浏览器与 Node 共用） |
| `app.js` | 界面交互 |
| `core.test.js` | `core.js` 的单元测试 |
| `CNAME` | GitHub Pages 自定义域名 |

无构建步骤、无第三方脚本或 CDN。zip 解压使用浏览器自带的 `DecompressionStream`（Chrome 103+、Firefox 113+、Safari 16.4+）。

## 开发

```sh
node --test core.test.js            # 单元测试（需要 Node 22+）
python -m http.server 18864 --bind 127.0.0.1   # 本地预览 http://127.0.0.1:18864/
```

推送到 `main` 后 GitHub Actions 自动运行测试，GitHub Pages 从 `main` 根目录发布。

### 自定义域名

`CNAME` 文件指定 `songlist.th1056.me`。DNS 中需要一条记录：

| 类型 | 名称 | 目标 |
|---|---|---|
| CNAME | `songlist` | `th-1056.github.io` |

使用 Cloudflare 时建议设为“仅 DNS”（灰色云朵），让 GitHub 签发 HTTPS 证书；证书签发后在仓库 Settings → Pages 勾选 Enforce HTTPS。
