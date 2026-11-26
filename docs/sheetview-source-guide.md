# Sheetview 源码导读

做完[从零制作 Edge 扩展](build-an-edge-extension.md)里的小查看器后，可以顺着一次真实操作读 Sheetview。先打开一份 CSV 再搜「苹果」。把下面的函数名放进编辑器搜索框，就能找到这次操作经过的代码。

## 1. 追一次打开文件

| 代码入口 | 看什么 |
| --- | --- |
| [manifest.json](../manifest.json) 与 [background.js](../background.js) | 清单声明工具栏操作和后台脚本。点击后，后台脚本打开扩展自己的 `viewer.html`。这段入口与教学示例相同。 |
| [viewer.html](../viewer.html) 与 [viewer.css](../viewer.css) | 找到 `id="file"` 的文件输入和 `id="table"` 的表格。HTML 定义可操作的元素，CSS 定义表格、明暗主题与打印样式。 |
| [viewer.js](../viewer.js) 的 `loadFile` | `change` 监听器取到用户选择的 `File`，`loadFile` 把文件和读取设置交给 `callWorker('open', …)`。成功后填入工作表选项并请求首屏。 |
| [workbook-worker.js](../workbook-worker.js) 的 `openFile` | CSV 走 `readCsv`，XLS 和 XLSX 则变成字节交给随包分发的 SheetJS。这里保存源数据，再把少量预览信息交回页面。 |
| [csv-reader.js](../csv-reader.js) 的 `readCsv` 和 `scanCsv` | `scanCsv` 将文件分块解码，逐批产出完整记录。`readCsv` 收集这些记录供查看，读取过程也检查查看器的行数、列数和文件大小上限。 |

两个名字里都有 Worker，职责不同。`background.js` 是浏览器管理的扩展 Service Worker，在打开标签页时处理工具栏点击。`workbook-worker.js` 是查看页用 `new Worker(…)` 创建的 Web Worker，打开文件后负责保存和处理数据。界面的事件处理和 DOM 更新仍在查看页。

## 2. 跟踪请求、状态和响应

教学示例禁用文件输入，一次只等一个结果。Sheetview 的查看页要同时支持多种操作。看 [viewer.js](../viewer.js) 的 `callWorker` 和 [workbook-worker.js](../workbook-worker.js) 末尾的 `self.onmessage`。

1. 页面产生一个递增的 `id`，把请求的 `resolve` 和 `reject` 存进 `requestQueue`，再发出 `{ id, action, payload }`。
2. Worker 按 `action` 选择函数。成功时回 `{ id, result }`，失败时带回同一个 ID 和错误信息。
3. 页面根据请求 ID 找到对应的 Promise。调用方可以用 `await callWorker(…)` 接结果，让界面代码集中在成功与失败时该显示什么。

输入关键词时，`queryFirstPage` 提交当前搜索、筛选和排序。Worker 的 `queryRows` 保存匹配行的索引，`page` 只把所需的行和列组装成单元格。这样，页面默认画 80 行就能翻页，工作线程还可以对全部匹配行做列体检、导出或统计。查看页还会比较查询开始时与收到结果时的关键词，避免较早的结果覆盖新的输入。

在开发者工具里，可以在 `callWorker` 的 `postMessage` 上设断点，然后输入搜索词，查看这次请求的 `id`、`action` 和 `payload.search`。继续运行后看 `drawTable` 收到的页面结果。断点会暂停所在的执行环境。

## 3. 看同一个解析器怎样服务两项功能

[CSV 解析器](../csv-reader.js)每次最多读 1 MiB，但文件中的一条记录可能横跨两块。例如带引号的地址可以包含逗号，带引号的备注还可以包含换行。`TextDecoder` 保留尚未解完的字节，`scanCsv` 自己保留引号状态、字段片段和当前行。等记录结束才把它交给下游。

同一个 `scanCsv(file, options)` 接受 `onBatch` 回调。查看器的 `readCsv` 用它收集行，[csv-split-worker.js](../csv-split-worker.js) 用它按目标大小把完整记录写入磁盘。`await onBatch(…)` 等上一批被处理完才继续读，可以避免写盘赶不上读取时积累大量结果。这是对抽象边界的实际选择：解析器负责识别记录，调用者决定记录去哪里。拆分入口在 [splitter.js](../splitter.js) 的 `startSplit`，由用户选定输出目录。

## 4. 从这里继续读

| 想理解什么 | 从哪里进去 |
| --- | --- |
| 当前筛选结果如何变成 XLS、XLSX 或 CSV | [viewer.js](../viewer.js) 的 `exportFile` 调用 [workbook-worker.js](../workbook-worker.js) 的 `buildExport`。跟着 `scope` 看它怎样选择原数据或匹配记录。 |
| 统计与绘图怎样分工 | [report-stats.js](../report-stats.js) 有 `numericSummary`、`validRows` 等统计函数。[report.js](../report.js) 的 `renderReport` 负责选择图形、组装数据和显示界面。散点绘制可抽样，描述统计仍使用全部有效数据。 |
| 图表和表格如何保存成 PDF | 在 [viewer.js](../viewer.js) 找 `tablePrintContent` 和 `printContent`。图表走 [report.js](../report.js) 的 `getReportPrint`，生成适合打印的图，再交给浏览器打印。 |
| 扩展如何做到断网可用 | 看 [manifest.json](../manifest.json) 的页面安全策略。产品的脚本和 Worker 从扩展目录加载，扩展页的 `connect-src 'none'` 限制网络连接。SheetJS 和 Plotly 都随包存放在 `vendor/`。 |

想验证一个修改，可以先用教学样表手动走一遍对应流程，再看[项目测试入口](../README.md#本地开发)。例如修改了 CSV 解析时，用 `node scripts/csv-reader-smoke.cjs` 检查关键输入。脚本名里的 `smoke` 指冒烟测试，目的是用少量样例快速确认流程仍能跑通。

## 练习

在教学示例里加入一个「清除搜索」按钮。先让按钮清空输入，再复用现有的 `filterRows` 和 `renderTable`。用样表验证：搜「苹果」剩两行，点按钮恢复三行，`001` 的前导零仍在。再到正式项目的 [viewer.js](../viewer.js) 找到 `queryFirstPage`，沿着它的调用者看为什么搜索和筛选都要刷新同一份结果。
