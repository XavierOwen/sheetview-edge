# Sheetview · 离线表格查看器

在 Microsoft Edge 中打开 XLS、XLSX 和 CSV，按列筛选、查看数据质量、生成图表，再把当前结果转成数据文件或 PDF。解析、统计和绘图都在本机完成。

[下载最新安装包](https://github.com/XavierOwen/sheetview-edge/releases/latest) · [个人网站项目页](https://xavierowen.github.io/projects/sheetview/)

## 断网安装

1. 下载发行页里的 `sheetview-edge-版本号.zip`，解压后将文件夹放在长期存放的位置。也可以把 ZIP 拷到断网电脑后再解压。
2. 在 Windows 或 macOS 上的 Edge 打开 `edge://extensions`，开启「开发人员模式」。
3. 点击「加载解压缩的扩展」，选中包含 `manifest.json` 的文件夹。
4. 从 Edge 扩展菜单点击「离线表格」，拖入文件或点击「选择文件」。

安装包包含全部运行资源。扩展没有网站访问权限，内容安全策略禁止运行时网络连接。关闭标签页后需要重新打开原文件。

## 处理一批记录

1. 在「按列筛选」添加条件。例如日期在某天且重量为空。多个条件同时生效。搜索框还可以在这些结果里继续找编号。
2. 在「列体检」选一列，查看缺失、不同值和重复值所在行的数量。点计数按钮就能把表格缩小到相应记录。
3. 勾选一至三列生成报告。报告会写明筛选条件和数据行数。可按字段类型查看分布、频数、走势、残差图和 3D 散点图。
4. 转换时选择「当前结果」或「原始数据」。前者按当前顺序导出全部匹配行，另附启用的标题行。后者按源数据导出。XLS、XLSX 默认保留原工作簿结构，CSV 一次导出一张表。
5. 「导出表格 PDF」可以指定匹配结果中的起止行和列范围，也可使用已勾选的列。表格用横版，分析报告用竖版。在 Edge 打印预览中选「另存为 PDF」。

## 格式和数据范围

- CSV 默认按文本保留原值，包括前导零。可手动选择 UTF-8、GB18030、UTF-16 和分隔符，也可逐列指定文本或数值。能安全转换的数值用于分析并以数值写入 XLS/XLSX。需要在 Excel 中原样显示编号时，可导出 XLSX 并保留该列的文本类型。
- CSV 分块读取并搜索整份文件，最多 128 MiB、100 万行、1,024 列及 500 万个字段，以先达到的限制为准。界面显示前 160 列。导出超大或特别稀疏的表时，程序会提示格式和单元格上限。
- Excel 工作簿保留有界预览。页面会提示纳入搜索和筛选的行列范围。「原始数据」转换仍使用源工作簿。公式以文件里已保存的值导出，XLS 和 XLSX 另保留数字格式。CSV 导出会用前置单引号保护疑似公式的文本。
- 报告最多处理 100,000 条匹配数据。更大的结果可以先加筛选。大图表抽样时会标注范围，描述统计仍使用报告所列的全部数据。
- 单份表格 PDF 最多 2,000 行、24 列、20,000 个单元格。预览会显示本次实际打印的行列范围。

## 性能改进

v0.2.0 改用数组存储工作表，减少解析与生成预览时查找单元格的开销。用同一份 30,000 行 × 8 列的合成 CSV 对比 v0.1.1 和 v0.2.0，后台打开文件并生成预览的中位耗时从 **220 ms 降到 38 ms**。测试在同一台机器的 Node.js（V8）中运行，每个版本预热一次后计时三次。

## 本地开发

扩展可直接加载源码目录。Node.js 只用于测试，建议 24 或更新版本。脚本名中的 `smoke` 是「冒烟测试」，即用少量样例先确认读取、筛选、转换和导出等关键流程能跑通。

```sh
node scripts/csv-reader-smoke.cjs
node scripts/smoke.cjs
node scripts/edge-smoke.cjs
```

浏览器冒烟测试使用独立 Edge 配置和合成数据，在打开查看器前启用离线模式。可用 `EDGE_PATH` 指定 Edge 可执行文件。

`viewer.js` 管理界面，`workbook-worker.js` 持有筛选结果并负责分页、体检和转换，`csv-reader.js` 按 1 MiB 分块读取 CSV。首次生成报告才加载 Plotly。`vendor/` 包含 SheetJS CE 0.20.3 和 Plotly.js 3.3.1 strict 版及各自许可证。

## English

Sheetview is an offline Microsoft Edge extension for XLS, XLSX and CSV. It provides column filters, data quality counts, chart reports, filtered exports and range-based PDF printing. Download the release ZIP, extract it, and load the folder as an unpacked extension. All runtime dependencies are included.
