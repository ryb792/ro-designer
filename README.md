<div align="center">

# 🚰 RO Designer · 净水器设计器

**厨下家用 RO 净水器的离线三维装配与仿真工具**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Windows 构建](https://github.com/ryb792/ro-designer/actions/workflows/windows-build.yml/badge.svg?branch=main)](https://github.com/ryb792/ro-designer/actions/workflows/windows-build.yml)
[![Runs offline](https://img.shields.io/badge/本机运行-不联网-green)](#windows-离线桌面版)

**[下载 Windows x64 离线版](https://github.com/ryb792/ro-designer/releases/latest)** · [从源码运行](#从源码运行)

</div>

---

设计文件保存在本机。默认工作台打开一套五级有桶 RO 参考装配，可直接编辑或新建空白方案。

![新版三维装配工作台，显示五级有桶 RO 样机和导出资料入口](docs/ui-3d.png)

1. 在「属性」填写柜内净空，给水槽、存水弯、铰链等固定物添加占位包络。添加三维元件，再用坐标或轴向手柄移动和旋转。元件外形、接口尺寸和备注可逐件修改。
2. 开启「流向」可看元件上的箭头。选中元件时，属性栏列出水流方向。点「接管」并选两个水口即可自动布管，选中水管后可手动增删路径点或拖动手柄。
3. 在「检查」查看管路、元件包络与拆装空间。确认一根水管后，在属性里点「锁定管路」，保存当前管形和裁管长度。接口或净空改变时，受影响的管路会提示复核。在「材料」可按编号定位水管并导出可用的裁管 CSV。
4. 在三维元件属性或原理图中填写水力参数，在原理图配置电路。三维仿真使用已校验管路的内径、管长和端点高差。
5. 点击「导出资料」选择 PDF 章节、三维视图和原始方案、裁管、材料、仿真等文件。三维视图默认选等轴总览，多文件自动打包为 ZIP。原始方案 JSON 可从「打开方案」导入。
6. 参考装配把废水限流和冲洗旁路汇入独立三维下水口。打开「仿真历史」可查看、命名已保存的运行；导出时可多选指定结果。

## 为什么做这个

DIY 一台 RO 净水器，网上资料要么是经验帖（说不清为什么），要么是工程仿真软件（学习成本高、对家用场景过重）。RO Designer 只做家用 RO 这一件事情：元件库就是电商能买到的通用配件，参数带来源可查，仿真结果能拿 TDS 笔和量杯实测对标。

## 特性

| | |
|---|---|
| **三维元件库** | 36 类轻量模型，含滤瓶、膜壳、阀、泵、压力桶、控制板、快接件和独立的 2 分下水口。参考装配将正常废水和冲洗排水汇入同一处下水口 |
| **物理布管** | 按毫米处理管外径、出管方向、接口直线留量和相切圆弧。区分英制 1/4″（6.35 mm）和公制 6 mm，支持自定义管材尺寸 |
| **装配检查** | 检测柜内边界、元件外形包络、滤瓶与 RO 膜拆装空间，以及管路自交、管与部件及管与管的间隙 |
| **键盘操作** | M 移动 · R 旋转 · C 接管 · Delete 删除 · Ctrl+Z/Y 撤销重做 · Ctrl+D 复制 · Ctrl+S 保存 |
| **稳态水力仿真** | 节点压力、流量、压降、产水量、废水比、回收率与 TDS，附数值残差和流量守恒检查 |
| **压力桶动态仿真** | 单桶充放、触点迟滞、定时冲洗与用水事件。可查看时序曲线、导出三类 CSV。[设置及模型边界](docs/pressure-tank-dynamics.md) |
| **电路与控制逻辑** | 回路连通性判定 + 水-电耦合定点迭代：水压→开关触点（迟滞）→负载通电→重解水力。完整复现**制水 / 满桶停机 / 用水自启 / 缺水保护 / 冲洗**等经典闭环；电源容量检查 |
| **工况与测试** | 龙头/泵/冲洗/压力桶/电脑板动作一键切换；滤芯堵塞度模拟寿命末期；进水压力、TDS 扫描曲线 |
| **实测校准** | 填实测纯水 TDS 与产水流量（支持 250ml 杯计时法），自动算偏差 |
| **设计资料导出** | PDF 章节可选，支持指定稳态和动态结果。动态报告含摘要、时序曲线及关键事件，可随包提供完整时序和事件 CSV |
| **方案管理** | 保存和恢复三维摆放、柜体尺寸、管材和路径点。已命名并保存过的方案在编辑后自动保存。旧方案可打开并继续整理三维摆放 |

## Windows 离线桌面版

从 [GitHub Releases](https://github.com/ryb792/ro-designer/releases/latest) 下载 `RO-Designer-Windows-x64.zip`，解压后双击 `RO-Designer.exe`。需要 64 位 Windows、已安装的 Microsoft Edge 及支持 WebGL 2 的绘图环境。桌面程序自带项目运行依赖，方案保存在 `%LOCALAPPDATA%\RO Designer\schemes`。

发布包由 GitHub Actions 在 Windows 上从源码测试、构建并打包。构建记录和每次成功构建的产物可在 [Windows 构建工作流](https://github.com/ryb792/ro-designer/actions/workflows/windows-build.yml) 查看。

点三维视图右上角的「适合窗口」，可在当前视角显示整套装配，包括台面上的龙头。

## 从源码运行

```bash
# 1. 克隆
git clone https://github.com/ryb792/ro-designer.git
cd ro-designer

# 2. 安装并启动
pip install -r requirements.txt
python -m uvicorn main:app --app-dir backend --host 127.0.0.1 --port 8000
```

打开 `http://127.0.0.1:8000`。Windows 也可双击 `start_designer.bat`。

- 修改前端后，在 `frontend` 下运行 `npm ci`、`npm test`、`npm run build`。构建结果位于 `backend/static/`。
- 重新打包桌面版时，在 Windows x64 上创建 `.desktop-venv`，安装 `requirements.txt` 和 `pyinstaller`，然后运行 `build_desktop.ps1`。

## 几何尺寸和管材

通用元件的外形、预装转接头与拆装留量是可修改的参考值。采购、打孔或裁管前，请使用具体型号尺寸复核，尤其是接头插入深度、滤瓶拆卸行程和实际管材的弯曲要求。

预设 PE 管包含 John Guest LLDPE 1/4″（外径 6.35 mm，最小弯曲半径 25.4 mm），以及同系列公制 6 mm 和 3/8″。装配校验使用几何约束和保守包络。[John Guest LLDPE 管材规格](https://www.johnguest.com/technical-information/speedfit-range/lldpe-tube-pe-range/)

## 电路怎么接（经典五级有桶机示例）

```text
电源(+/−) → 电脑板(DC+/DC−)
电脑板「泵+」→ 低压开关 K1/K2 → 高压开关 K1/K2 → 泵 E+ ；泵 E− → 电源−（共负极）
电脑板「进阀+」→ 进水电磁阀 E+ ；电磁阀 E− → 电源−
电脑板「冲洗+」→ 冲洗阀 E+ ；冲洗阀 E− → 电源−（可选）
```

接了电线和电源后仿真自动进入**电路控制模式**（结果面板「控制」页看负载通断/触点状态/动作解释）；没接电路的元件按各自手动参数。核心闭环：

- **满桶停机**：桶压 ≥ 高压开关断开值（默认 2.5 bar）→ 触点断开 → 泵断电；止逆阀保压，停机状态保持
- **用水自启**：龙头放水 → 桶压回落 ≤ 恢复值（默认 2.0 bar）→ 触点闭合 → 泵自启
- **缺水保护**：低压开关处压力 ≤ 断开值（默认 0.5 bar）→ 泵断电，压力回升自恢复

## 仿真模型

- **未知量**：各节点压力 + 各路径流量；**方程**：节点流量守恒 + 元件特性 `Q = f(ΔP)`
- 管道：Darcy–Weisbach 摩擦损失，三维装配管按起点和终点的有符号高差计算静水压变化。组件内部的高度差按集中参数近似。[美国能源部流体手册](https://archives.standards.doxcelerate.com/documents/doe-hdbk-1012-3-92-thermodynamics-heat-transfer-and-fluid-flow-volume-3-of-3)
- 滤芯：`ΔP = K·Q²`（额定流量-压降标定；堵塞度 0~1 → 压降 ×1~10）
- RO 膜：`Q_perm = A·(ΔP − Δπ)`，A 按额定通量 + 标定测试压力反推；Δπ = 0.00084 × TDS（bar）；双向（背压超过渗透压会倒灌）；浓水侧流道按线性阻力
- 泵：理想扬程曲线 `ΔP = H0 − kQ²`
- 阀/龙头：孔口方程（额定压差-流量标定 × 开度）
- TDS：沿流路按脱除率传播，支路流量加权混合，RO 浓水按质量守恒浓缩；无流入信息的位置诚实显示 N/A，不编造数值
- 求解：平滑方程粗解后使用硬方程精解。报告列出求解残差和流量守恒误差，便于核对方程收敛。

> **关于活性炭与 TDS**：活性炭脱除的是余氯/有机物/异味，**不脱除溶解性无机盐（TDS）**——本工具按脱除率 0 处理，TDS 笔实测可证实。元件库保留 `tds_removal` 字段，供后续余氯/污染物模型使用。

## 实测对照

1. 记录进水压力、水温、进水和纯水 TDS，以及龙头和压力桶处于什么工况。
2. 用 250 mL 量杯计时，接满用时 n 秒对应 15/n L/min。
3. 在「仿真 → 实测对照」填入实测值，查看绝对差和相对差。进水压力与 TDS 等用于记录和对齐工况，在元件参数里修改仿真输入。

## 参数与价格来源

元件默认参数来自通用配件规格与公开测评（2026-12 查询）：什么值得买 DIY 净水器教程系列、酷安组装帖、科创论坛 RO 系统帖、京东选购指南、lefoopump 安装手册。每条 BOM 记录均标注来源。**这些是典型值不是定值**，选型后请按实际产品规格书修改（选中元件即可改）。

## 已知限制

1. **稳态不含时间**：压力桶充放、泵启停的动态过程看不到（桶在稳态里是「背压边界/死端」两种模式）
2. **泵是理想抛物线**：只能判断方向与量级；真实隔膜泵有失速区，前置堵塞的影响会被泵的压差补偿掩盖（表现为泵前压力下降，而不是产水量暴跌）
3. **局部阻力**：通用三通和弯头按理想汇流点处理。局部压降随管径、流速和接头结构变化。[美国能源部流体手册](https://www.energy.gov/sites/default/files/2026-04/DOE-HDBK-1012-92_VOL3.pdf#page=56)
4. **膜的标称值对应指定工况**：例如 FilmTec BW60-1812-75 的 75 GPD 额定值对应 50 psi、25 °C、250 ppm 和 15% 回收率。通用膜参数用于估算，实机比较时请填选定型号和相应工况。[DuPont 膜规格书](https://www.dupont.com/content/dam/water/amer/us/en/water/public/documents/en/RO-FilmTec-BW60-1812-75-PDS-45-D01705-en.pdf#page=1)
5. **用途**：用于初步选型与工况比较。流量和压力要对照实测，TDS 用于估算盐分变化，饮水安全由对应检测确定。

设计流程审查和后续迭代顺序见 [设计审查](docs/designer-review.md)。

## 目录结构

```text
ro-designer/
├── start_designer.bat        # 一键启动（Windows）
├── requirements.txt          # fastapi uvicorn numpy scipy reportlab
├── backend/
│   ├── main.py               # FastAPI：仿真 API / 元件库 / 方案存取 / PDF / 静态托管
│   ├── solver.py             # 稳态求解内核（水-电耦合控制迭代 + Newton + TDS 传播 + 检查项）
│   ├── report.py             # ReportLab PDF 报告
│   ├── data/components.json  # 元件库（参数/默认值/价格/来源）
│   ├── data/schemes/         # 保存的方案（个人数据不入库）
│   └── static/               # 前端预构建产物（已入库，改前端后重新 build）
├── frontend/                 # React + React Flow + Vite 源码
├── docs/ui.png               # README 界面图
└── tests/                    # test_typical.py（手动 6 工况）· test_circuit.py（电路 7 场景）
```

## 开发

```bash
# 后端
cd backend && python -m uvicorn main:app --port 8000 --reload
# 前端（改代码后）
cd frontend && npm install && npm run build   # 产物输出到 backend/static
# 测试
python tests/test_typical.py    # 手动模式 6 工况
python tests/test_circuit.py    # 电路控制 7 场景
```

API：`POST /api/simulate`（节点图 JSON → 结果 JSON）、`GET /api/components`、`POST/GET/DELETE /api/schemes/{name}`、`POST /api/report`。

## Roadmap

动态仿真（压力桶充放/泵启停）· 余氯/污染物模型 · 纯水置换冲洗的动态过程 · 品牌滤芯库 · 多方案对比 · 换芯寿命提醒。欢迎 Issue / PR。

## 许可

[MIT](LICENSE)。元件价格与来源信息仅作参考（2026-12 行情），不构成购买建议；仿真结果用于 DIY 辅助设计，**不能替代专业安装与安全审查**。
