# Sheetview · 离线表格查看器

Sheetview 是面向 Windows 和 macOS 上 Microsoft Edge 的表格扩展。拖入 XLS、XLSX 或 CSV，就能预览、转换格式，或勾选数据列生成分析报告。

[下载最新安装包](https://github.com/XavierOwen/sheetview-edge/releases/latest) · [个人网站项目页](https://xavierowen.github.io/projects/sheetview/)

## 安装和使用

1. 下载发行页里的 `sheetview-edge-版本号.zip`，解压到准备长期存放的位置。断网电脑可以用本地介质拷贝安装包。
2. 在 Edge 地址栏打开 `edge://extensions`，开启「开发人员模式」。
3. 点击「加载解压缩的扩展」，选中包含 `manifest.json` 的文件夹。
4. 从 Edge 扩展菜单打开「离线表格」，拖入文件或点击「选择文件」。

查看区支持切换工作表、搜索、按表头排序、分页和明暗主题。勾选一到三列，再点击「分析所选列」，即可查看描述统计和适合字段类型的图表。数值列可看直方图、散点图和残差图，类别列可看频数，日期配合数值可看走势，三列数值可看可旋转的 3D 散点图。导出表格或报告时，在打印对话框选择「另存为 PDF」。

解析和作图所需的库都在安装包里。扩展不请求网站权限，内容安全策略禁止网络连接。文件由当前标签页和本地 Web Worker 处理，关闭标签页后需要重新打开原文件。

## 数据范围

- 查看和分析使用预览范围。超过上限时，页面会显示实际预览的行列数。预览最多 100,000 行、160 列及 350,000 个单元格，以先达到的限制为准。超过 64 MiB 的输入文件需先拆分。
- 大图表使用有标记的抽样或类别上限。报告的描述统计以当前筛选结果为准，数据范围会写入报告。
- 转换使用源工作簿。XLS 和 XLSX 导出各表的单元格值及数字格式，公式使用文件里已保存的结果。CSV 一次导出当前工作表，导入时保留前导零等文本，导出时对疑似公式的文本加前置单引号。
- 表格 PDF 默认导出筛选结果的前 500 行和前 12 列，勾选列时只打印所选列。需要整表时请选择表格格式。旧版 XLS 有 65,536 行和 256 列的上限。

## 本地开发

扩展可直接加载源码目录，无需构建。使用 Node.js 运行冒烟检查。

```sh
node scripts/smoke.cjs
```

`viewer.js` 负责交互，`workbook-worker.js` 在后台解析和转换，`report.js` 生成统计和图表。打开查看器时只加载界面代码，打开文件后才启动解析，首次生成报告时才加载绘图库。表格按页渲染，搜索输入短暂停顿后再刷新。

`vendor/` 内含 SheetJS CE 0.20.3 和 Plotly.js 3.3.1 strict 版，随附各自的许可证。

## English

Sheetview is an offline Microsoft Edge extension for viewing and converting XLS, XLSX, and CSV files. Select up to three columns for charts and descriptive statistics, then save a table or report as a PDF. Download the release ZIP, extract it, and load its folder as an unpacked extension in Edge. All runtime dependencies are included.
