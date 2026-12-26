# 压力桶动态仿真 V1

在「仿真」中选择「动态」。先选取当前方案的初始桶压或水量，再设置时长和用水、进水或冲洗事件。可用「空桶充满」「满桶取水重启」和「定时纯水冲洗」起步，运行前可修改具体时间、元件及数值。需要复现实际冲洗定时器时，在开启和关闭事件上设置同一重复周期。

- 使用原理图时，计算使用图中元件给出的参数。使用三维装配时，同一水路再计入已布管的实际长度、内径和端点高差。草稿管路或待复核的锁定管路需处理后才能运行三维仿真。
- 动态仿真对方案快照运行。已保存的桶压、触点、布局和管路锁定由原方案继续管理。方案变化后，界面会标明上次结果的输入已过时。
- 压力为表压，流量为 L/min，时间为秒。桶流量为正时充水，为负时供水。开关按自身接入位置的压力和上一次触点状态动作。隔离压力显示为未知。初始压力在迟滞带内或未知时，请填写相应开关的初始触点。
- 有效总容积优先按桶的气水总容积填写。留空时使用标称美制加仑换算。桶压达到输入的额定表压且仍有入流时会停止。未测的 TDS 可留空，浓度未知时图表会断开、CSV 留空。
- 动态结果提供时序、事件和摘要三种 CSV。事件前后的样本可共用同一个时间戳，`phase` 区分两侧。在软件中取消长时计算会保留已完成的区间。
- 在「仿真历史」中查看和命名不同运行。已保存的方案在新增结果或更名后会立即保存历史，重开方案后可继续查看。
- 在「导出资料」中勾选一个或多个历史结果。PDF 中列出各次运行的摘要、曲线和关键事件。「仿真结果文件」给每个动态结果导出完整时序与事件 CSV，给每个稳态结果导出 JSON。

## 接口

`POST /api/simulate/dynamic` 接收 `graph`、`mode`、`duration_s`、`initial_state`、`events` 和 `integrator_options`。`mode` 为 `schematic` 或 `assembly`。装配模式需要有效物理管段展开后的图。

| 输入 | 字段 |
| --- | --- |
| 初始桶状态 | `pressure_bar` 或 `volume_l`。可选 `tds_ppm`、`capacity_l`、`precharge_bar`、`rated_bar` |
| 初始触点 | `initial_state.contacts`，以开关 ID 为键，`true` 闭合、`false` 断开 |
| 事件 | `time_s`、`component_id`、`parameter`、`value`。可选 `repeat_interval_s` |
| 积分和采样 | `max_step_s` 默认 5 秒。`sample_interval_s` 独立控制输出密度 |

通过计划修改龙头 `open_pct`、进水口 `p_in` 或 `tds_in`、双端口冲洗阀 `open`、旁路冲洗阀 `open_pct` 或电脑板 `action`。电气接线有效时，负载仍由回路驱动。空桶允许流入，耗尽后停止供水，直至入口重新有充水条件。

响应包含 `status`、`samples`、`events`、`totals`、`diagnostics`、`assumptions` 和 `input_fingerprint`。API 以 `completed`、`stopped`、`cancelled` 区分完成、诊断停止及主动取消。提供 UUID `run_id` 后，可用 `DELETE /api/simulate/dynamic/{run_id}` 请求取消，原请求会返回已完成部分。稳态端点仍为 `POST /api/simulate`。

全周期水量按进水减去龙头、废水和桶储量变化核验。膜产水、冲洗阀通量是支路指标，其中冲洗流量可能同时计入废水，不能再次从总量扣除。桶内盐质量以入桶和出桶的浓度与净流量核验。

## 模型和实机校准

按等温气囊和桶水均匀混合估算。计算可以处理制水、待机、用水、缺水和按计划冲洗。冲洗曲线表示冲洗水量、来源 TDS 和控制状态。膜壳及管内的滞留容积、水锤、材料疲劳和压力容器或饮用水检测不在 V1 模型范围内。

实机校准需记录同一台设备的有效总容积、预充、额定表压、开关实测动作点、进水压力和水质。分别量取空桶至停机、用水至回充、定时冲洗三个周期的时间和纯水、废水量。GGdot 方案将关键指标相对实测误差 10% 以内作为校准目标。本分支的软件验收使用固定测试图及参考参数，实机误差尚未测量。 [设计和 T01–T16 验收方案](https://chatgpt.com/space/page_c227529192fc81918cde5b9cfab3b6a4)

## 软件验收

| 条目 | 验收覆盖 |
| --- | --- |
| T01、T02、T11 | `tests/test_tank_physics.py` 检查 Boyle 模型正反转换、恒流充放时间和桶水 TDS 混合 |
| T03–T10 | `tests/test_dynamic.py` 验证空桶充水、满桶待机、取水重启、触点记忆、低压保护、周期冲洗、并行用水和排空回充 |
| T12–T14 | 同一套测试核对全系统水量与桶盐量守恒、倒流时的冲洗 TDS、步长减半、异常输入、求解和额定压力停止以及取消 |
| T15 | 自动化测试对比原理图和展开后的实际管路，Windows 界面验收检查待复核锁管时拒绝提交三维请求 |
| T16 | 稳态、电路、三维、保存、PDF 和 CSV 回归。Windows 离线程序用修正后的实际冲洗图检查保存再打开、重复运行、图表与 CSV 逐行对应 |

在 Windows 上从已构建的前端本地打包，并运行冻结版 API 验收脚本。

```powershell
npm.cmd run build --prefix frontend
.\build_desktop.ps1 -Name RO-Designer-Dynamics-V1
.\.desktop-venv\Scripts\python.exe tests/smoke_windows_exe.py dist/RO-Designer-Dynamics-V1.exe
```
