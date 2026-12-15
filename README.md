# Sheetview · 离线表格查看器

在 Microsoft Edge 中打开 XLS、XLSX 和 CSV，按列筛选、查看数据质量、生成图表，再把当前结果转成数据文件或 PDF。解析、统计和绘图都在本机完成。

[在线体验](https://xavierowen.github.io/sheetview-edge/) · [下载离线版](https://github.com/XavierOwen/sheetview-edge/releases/latest) · [个人网站项目页](https://xavierowen.github.io/projects/sheetview/)

表格在浏览器本地处理，不会上传。

v0.6.1 修复了部分第三方软件生成的 Excel 文件只显示前几行的问题。Sheetview 根据实际单元格计算工作表范围。

想自己写一个？从空文件夹做出能断网运行的 CSV 查看器。[从零制作浏览器扩展](docs/build-an-edge-extension.md) · [Sheetview 源码导读](docs/sheetview-source-guide.md) · [可直接加载的示例](examples/first-extension/)

## 断网安装

1. 下载发行页里的 `sheetview-edge-版本号.zip`，解压后将文件夹放在长期存放的位置。也可以把 ZIP 拷到断网电脑后再解压。
2. 在 Windows 或 macOS 上的 Edge 打开 `edge://extensions`，开启「开发人员模式」。
3. 点击「加载解压缩的扩展」，选中包含 `manifest.json` 的文件夹。
4. 从 Edge 扩展菜单点击「离线表格」，拖入文件或点击「选择文件」。

安装包包含全部运行资源。扩展没有网站访问权限，内容安全策略禁止运行时网络连接。关闭标签页后需要重新打开原文件。

## 调整查看界面

- 打开表格后，查看区会随窗口宽高展开。拖动表格下方的横条可以缩放高度，双击恢复自动。短窗口可以滚动页面访问下方的导出工具。
- 点击「专注查看」可以腾出更多空间，保留工作表切换、搜索和翻页。再次点击或按 Esc 退出。
- 拖动列标题右边的分隔线可调整列宽，双击按表头和当前页的内容适配。用键盘时，聚焦分隔线后可按左右键微调，按 Enter 适配。
- 「显示设置」里可独立选择界面与数据的字号和本机字体，也可调行距、开关换行与十字高亮、冻结前 1–3 个可见数据列、临时隐藏列。行号始终冻结。宽度不足时会少冻结几列，留出横向滚动空间。
- 双击单元格可查看和复制完整文本。聚焦表格后，可用方向键定位并按 Enter 打开。隐藏列只影响屏幕显示，搜索、转换和 PDF 仍按原有范围处理。
- 显示偏好保存在当前浏览器。列宽和隐藏列按文件与工作表保存，最近 20 份工作表布局可恢复。「恢复默认」重置当前表的布局与全局显示偏好。

## 处理一批记录

1. 在「按列筛选」添加条件。例如日期在某天且重量为空。多个条件同时生效。搜索框还可以在这些结果里继续找编号。
2. 在「列体检」选一列，查看缺失、不同值和重复值所在行的数量。点计数按钮就能把表格缩小到相应记录。
3. 勾选一至三列生成报告。报告会写明筛选条件和数据行数。可按字段类型查看分布、频数、走势、残差图和 3D 散点图。
4. 转换时选择「当前结果」或「原始数据」。前者按当前顺序导出全部匹配行，另附启用的标题行。后者按源数据导出。XLS、XLSX 默认保留原工作簿结构，CSV 一次导出一张表。
5. 「导出表格 PDF」可以指定匹配结果中的起止行和列范围，也可使用已勾选的列。表格用横版，分析报告用竖版。在 Edge 打印预览中选「另存为 PDF」。

## 图表和统计报告

- 统计卡显示有效、缺失和类型不符的数量。多列图注明完整匹配行数和实际绘制点数。Pearson 线性相关用全部有效配对计算，残差图有零线，便于检查误差波动。
- 数值列的直方图、箱线图和分组统计使用全部有效数据。报告列出 Q1、中位数、Q3 和 P95。分位数按排序后的位置 `(n − 1) × p` 线性插值，样本标准差的分母为 `n − 1`。
- 分类频数默认横向排列，前 10 类之外合入「其他」。日期与数值可按日或周汇总为中位数，并查看每期有效记录数。
- 屏幕图表跟随明暗主题。PDF 使用白底，二维图优先以 SVG 保留矢量。三列数值的交互 3D 图在 PDF 中使用二维散点和第三列色标。

## 拆分大 CSV

点击「拆分 CSV」选择源文件。打开 CSV 时达到查看上限，查看器也会直接打开拆分设置。

- 源 CSV 最大 **2 GiB**。每份默认 **50 MiB**，可设为 1–100 MiB。需要逐份分析时，勾选「每份最多 10 万条数据」。数据行数不含表头。
- 每份默认重复首行表头。拆分按完整记录进行，保留字段值、原有顺序和分隔符。带引号的跨行字段会留在同一份，输出采用带 BOM 的 UTF-8。
- 选择输出目录后，扩展会新建一个文件夹，逐份写入 `part-0001.csv`、`part-0002.csv` 等文件。停止拆分会保留已完成的分片。
- 单条记录连同表头放不进一份时，界面会提示调整分片大小。行数和字段数也会参与切分，以便分片能直接打开。

## 格式和数据范围

- CSV 默认按文本保留原值，包括前导零。可手动选择 UTF-8、GB18030、UTF-16 和分隔符，也可逐列指定文本或数值。能安全转换的数值用于分析并以数值写入 XLS/XLSX。需要在 Excel 中原样显示编号时，可导出 XLSX 并保留该列的文本类型。
- CSV 分块读取并搜索整份文件，最多 100 MiB、100 万行、1,024 列及 500 万个字段，以先达到的限制为准。界面显示前 160 列。导出超大或特别稀疏的表时，程序会提示格式和单元格上限。
- XLS 和 XLSX 最大 64 MiB，使用有界预览。页面会提示纳入搜索和筛选的行列范围。「原始数据」转换仍使用源工作簿。公式以文件里已保存的值导出，XLS 和 XLSX 另保留数字格式。CSV 导出会用前置单引号保护疑似公式的文本。
- 报告最多处理 100,000 条匹配数据。更大的结果可以先加筛选。大图表抽样时会标注范围，描述统计仍使用报告所列的全部数据。
- 单份表格 PDF 最多 2,000 行、24 列、20,000 个单元格。预览会显示本次实际打印的行列范围。

## 性能改进

v0.5.0 在 Apple M3 的 macOS Edge 离线测试中，用一份 100,000 行 × 4 列的合成 CSV，从选择文件到表格就绪约 **211 ms**。首次分类报告（含加载绘图库）约 **545 ms**，接着生成三列 3D 报告约 **472 ms**。预热后的双列回归报告测了三次，中位耗时 **240 ms**。报告耗时计至图表就绪。

v0.2.0 改用数组存储工作表，减少解析与生成预览时查找单元格的开销。用同一份 30,000 行 × 8 列的合成 CSV 对比 v0.1.1 和 v0.2.0，后台打开文件并生成预览的中位耗时从 **220 ms 降到 38 ms**。测试在同一台机器的 Node.js（V8）中运行，每个版本预热一次后计时三次。

## 本地开发

扩展可直接加载源码目录。Node.js 只用于测试，建议 24 或更新版本。脚本名中的 `smoke` 是「冒烟测试」，即用少量样例先确认读取、筛选、转换和导出等关键流程能跑通。

```sh
node scripts/csv-reader-smoke.cjs
node scripts/smoke.cjs
node scripts/report-stats-smoke.cjs
node scripts/edge-smoke.cjs
node scripts/report-edge-smoke.cjs
node scripts/split-edge-smoke.cjs
```

浏览器冒烟测试使用独立 Edge 配置和合成数据，在打开查看器前启用离线模式。可用 `EDGE_PATH` 指定 Edge 可执行文件。拆分测试加 `--near-2g` 可验证接近 2 GiB 的 CSV，需要约 5 GiB 临时磁盘空间。

`viewer.js` 管理界面，`viewer-display.js` 负责表格布局和显示偏好。`workbook-worker.js` 持有筛选结果并负责分页、体检和转换，`csv-reader.js` 按 1 MiB 分块读取 CSV，`csv-split-worker.js` 将拆分结果逐份写入磁盘。首次生成报告才加载 Plotly。`vendor/` 包含 SheetJS CE 0.20.3 和 Plotly.js 3.3.1 strict 版及各自许可证。

## English

Sheetview is an offline Microsoft Edge extension for XLS, XLSX and CSV. It provides column filters, data quality counts, chart reports, filtered exports and range-based PDF printing. CSV files up to 2 GiB can be split into smaller files offline. Download the release ZIP, extract it, and load the folder as an unpacked extension. All runtime dependencies are included.
