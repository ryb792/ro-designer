# RO Designer · 净水器设计器

在 Windows 上离线设计厨下家用反渗透（RO）净水器。先在三维柜体里摆放元件、检查布管和拆装空间，再仿真制水、取水或冲洗，最后导出可交给装配人员的图纸和清单。

**[下载最新 Windows 版](https://github.com/ryb792/ro-designer/releases/latest)** · [更新日志](CHANGELOG.md) · [所有版本](https://github.com/ryb792/ro-designer/releases)

![RO Designer 三维工作台，显示柜内五级有桶参考装配、管路和设计资料导出入口](docs/ui-3d.png)

## 下载并打开

1. 打开 [最新正式版](https://github.com/ryb792/ro-designer/releases/latest)，在发布附件（Assets）中下载 `RO-Designer-Windows-x64.zip`。
2. 解压整个 ZIP，双击 `RO-Designer.exe`。程序自带运行依赖，打开后可离线使用。
3. 首次打开会显示五级有桶参考方案。可以直接修改，也可以点「新建」从空白方案开始。

桌面版需要 64 位 Windows 和 Microsoft Edge。三维视图需要 WebGL 2。三维视图无法初始化时，可切换到「原理图」编辑和仿真。

## 从参考方案开始

| 想做什么 | 在哪里操作 |
| --- | --- |
| **确认柜内放得下** | 在「三维装配」填写柜内净空，将水槽、存水弯和铰链等设置为占位物。在「检查」查看碰撞和滤瓶、RO 膜的拆装空间。 |
| **布管并准备下料** | 点「接管」选择两个水口。自动布管后可手动调整路径，确认后点「锁定管路」保留形状和裁切长度。改动影响已锁定管路时，工作台会提示复核。 |
| **比较制水工况** | 在「仿真」运行稳态，查看流量、压力、回收率和 TDS。切到「动态」可看单压力桶充放水、泵启停和定时冲洗。三维仿真会使用已校验的管长、内径和高差。 [动态仿真指南](docs/pressure-tank-dynamics.md) |
| **按型号检查性能** | 在「元件型号库」搜索厂家或型号，核对规格书、适用范围和单位，再应用到方案里的同类元件。可复制内置型号或导入自己的测点。 |
| **用实测数据校准** | 在「实测校准」录入工况或导入 CSV、JSON，标记独立验证组。比较误差后，检查拟合值并确认应用。工况与校准历史随方案保存，可恢复应用前的参数。 |
| **估算停机后的首杯水** | 在「仿真 → 动态」启用水质，设置停机时间、管路初始状态和首杯体积，使用时间事件安排取水和冲洗。对比已保存工况的 TDS 曲线、达目标用时和排水量。 [动态水质和参数说明](docs/water-quality.md) |
| **保存和分享** | 先给方案命名并保存。「仿真历史」可以命名和重看结果。「导出资料」可以选择稳态、动态结果、PDF 章节、三维视图、清单 CSV 和原始方案 JSON，多份文件可打成 ZIP。 |

三维视图右上角的「适合窗口」可以一次显示整套装配，包括台面上的龙头。参考装配已将废水限流和冲洗排水汇入同一个 2 分下水口。

也可以从空白方案切到「原理图」开始。每添加一个元件，三维视图就会生成初始摆位。连接水口后，三维视图会尝试布管。在三维中调整安装位置、朝向并检查柜内净空、拆装空间和弯管半径。原理图与三维共用元件和连接，各自保存摆放位置。「整理原理图」用于拉开二维卡片的间距。

## 方案保存与升级

桌面版方案保存在 `%LOCALAPPDATA%\RO Designer\schemes`。命名并保存过的方案后续会自动保存，重开软件可在「打开方案」里找到。也可以从「导出资料」导出方案 JSON，再用「打开方案」导入。

自定义型号保存在 `%LOCALAPPDATA%\RO Designer\user_component_models.json`。通过「导出自定义库」备份。应用到方案的型号和参数会随方案一起保存，方便交接或离线重算。

升级时下载并解压最新 ZIP，运行其中的 `RO-Designer.exe`。在每个发布页和 [更新日志](CHANGELOG.md) 可以查看版本变化。

## 按实际配件校核

- 元件尺寸、接口、拆装留量和价格为参考值。按实际型号和现场尺寸填写，施工前复核接头插入深度、管材最小弯曲半径和检修空间。 [设计审查](docs/designer-review.md) · [John Guest 管材规格](https://www.johnguest.com/technical-information/speedfit-range/lldpe-tube-pe-range/)
- 仿真适合初步选型和比较工况。在「仿真 → 实测对照」可快速记录流量和 TDS，支持使用 250 mL 量杯计时。「实测校准」可管理多工况、独立验证和拟合记录。进水压力、水温和用水条件应与实测工况对齐。 [模型假设与实机校核](docs/pressure-tank-dynamics.md#模型和实机校准)
- 默认参数和清单价格来自通用配件，来源随元件和材料清单显示。压力、流量和饮用水安全需要对应的现场测量与检测。

<details>
<summary>参考方案的电路和快捷键</summary>

经典五级有桶机可按下面的端子安排绘制仿真接线。连接电源和电线后，在「仿真 → 控制」可查看负载和触点。未接线元件按手动参数运行。

```text
电源(+/−) → 电脑板(DC+/DC−)
电脑板「泵+」→ 低压开关 K1/K2 → 高压开关 K1/K2 → 泵 E+
泵 E− → 电源−
电脑板「进阀+」→ 进水电磁阀 E+；电磁阀 E− → 电源−
电脑板「冲洗+」→ 冲洗阀 E+；冲洗阀 E− → 电源−（可选）
```

| 操作 | 快捷键 |
| --- | --- |
| 三维移动、旋转、接管工具 | `M`、`R`、`C` |
| 复制选中元件、删除选中元件或连线 | `D`、`Delete` |
| 取消选择或接管 | `Esc` |
| 撤销、重做 | `Ctrl+Z`、`Ctrl+Y` 或 `Ctrl+Shift+Z` |
| 保存方案 | `Ctrl+S` |

三维视图用左键拖动旋转，用中键或 `Shift` 加左键拖动平移，滚轮缩放。原理图在空白处用左键框选，用中键或空格加左键拖动平移。输入框里的文字编辑使用系统快捷键。

稳态用设定桶压计算单一工况。动态可计算单压力桶充放水、水质滞留与置换。稳态和动态都使用同一组性能参数，未选型的部件沿用通用模型。实机设计应复核配件尺寸、额定压力和现场实测。软件仿真不代替饮用水安全检测或压力容器认证。 [稳态模型](docs/designer-review.md#仿真合理性) · [动态模型](docs/pressure-tank-dynamics.md#模型和实机校准)

</details>

## 反馈与源码

遇到问题时，可以在 [Issues](https://github.com/ryb792/ro-designer/issues) 提交软件版本、复现步骤和截图。

<details>
<summary>从源码运行</summary>

```bash
git clone https://github.com/ryb792/ro-designer.git
cd ro-designer
python -m pip install -r requirements.txt
python -m uvicorn main:app --app-dir backend --host 127.0.0.1 --port 8000
```

打开 `http://127.0.0.1:8000`。Windows 上也可运行 `start_designer.bat`。修改前端后，运行 `npm ci --prefix frontend`、`npm test --prefix frontend` 和 `npm run build --prefix frontend`。

- [Windows 打包和发布说明](docs/windows-release.md)
- [动态仿真接口、模型及验收](docs/pressure-tank-dynamics.md)
- [v1.3.0 验收记录](docs/v1.3.0-acceptance.md)
- [设计审查和稳态仿真说明](docs/designer-review.md)

</details>

按 [MIT 许可证](LICENSE) 开源。
