<div align="center">

# 🚰 RO Designer · 净水器设计器

**A local-first, EDA-like designer for DIY reverse-osmosis water purifiers.**
**家用 RO 净水器的「类 EDA」设计工具：画水路、连电路、跑仿真、出报告。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Platform](https://img.shields.io/badge/平台-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#快速开始)
[![Runs offline](https://img.shields.io/badge/本机运行-不联网-green)](#快速开始)

</div>

---

把 DIY 净水器拆成三步，全部在本机完成（不联网、数据不出本机）：

1. **画**：从 28 项 DIY 通用配件库里拖元件进画布，连出水路，再给泵、电磁阀、高低压开关接上电线
2. **仿**：点「仿真」，稳态水力 + 水-电耦合控制逻辑一起算——产水量、废水比、回收率、TDS、开关触点状态、电源容量全出来
3. **出**：实测校准对标自家机器（偏差 <10% 达标），一键导出含方案图、仿真结果、BOM 成本清单的 PDF 报告

<div align="center">

![界面](docs/ui.png)

</div>

## 为什么做这个

DIY 一台 RO 净水器，网上资料要么是经验帖（说不清为什么），要么是工程仿真软件（学习成本高、对家用场景过重）。RO Designer 只做家用 RO 这一件事情：元件库就是电商能买到的通用配件，参数带来源可查，仿真结果能拿 TDS 笔和量杯实测对标。

## 特性

| | |
|---|---|
| **拟物画布** | 元件按实物示意绘制（滤瓶/膜壳/泵/压力桶/电脑板…），无外框；端口是可见接头（水口=快接头、电端子=金色接线柱），带功能标注（进水/纯水/浓水/E+/E−） |
| **有向一对一连线** | 出水口→进水口才能连上；水口接电线、端口重复接线会被拒绝并提示；止逆阀接反直接不导通 |
| **键盘操作** | Backspace 删除 · Ctrl+Z/Y 撤销重做 · Ctrl+D 复制 · 方向键微移（Shift=1px）· **框选多选**整体拖动 · Ctrl+S 保存 |
| **稳态水力仿真** | 节点压力、各元件流量/压降、产水流量、废水比、回收率、产水/浓水 TDS（Newton 迭代 + least_squares 兜底，残差自检 <1e-6） |
| **电路与控制逻辑** | 回路连通性判定 + 水-电耦合定点迭代：水压→开关触点（迟滞）→负载通电→重解水力。完整复现**制水 / 满桶停机 / 用水自启 / 缺水保护 / 冲洗**等经典闭环；电源容量检查 |
| **工况与测试** | 龙头/泵/冲洗/压力桶/电脑板动作一键切换；滤芯堵塞度模拟寿命末期；进水压力、TDS 扫描曲线 |
| **实测校准** | 填实测纯水 TDS 与产水流量（支持 250ml 杯计时法），自动算偏差 |
| **BOM 与 PDF** | 按画布自动统计数量 × 单价（标注来源与日期）；PDF 含方案图 + 结果 + 参数 + BOM |
| **方案管理** | 命名保存 / 载入 / 删除 / 覆盖修改 / **自动保存**（防抖 2.5s，不影响撤销） |

## 快速开始

```bash
# 1. 克隆
git clone https://github.com/ryb792/ro-designer.git
cd ro-designer

# 2. 启动（Windows：直接双击 start_designer.bat）
pip install -r requirements.txt
cd backend && python -m uvicorn main:app --port 8000
```

打开 `http://127.0.0.1:8000`。画布上预置了一条**五级有桶机示例（含水路 + 电路接线）**，点「▶ 仿真」立即出结果。

- 前端已预构建（`backend/static/` 已入库），日常使用**不需要 Node**
- 只有改前端代码时才需要：`cd frontend && npm install && npm run build`
- Windows 用户双击 `start_designer.bat`，脚本自动检测依赖并按需建虚拟环境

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
- 管道：Darcy-Weisbach（Churchill 全范围摩擦系数，层流自动退化）
- 滤芯：`ΔP = K·Q²`（额定流量-压降标定；堵塞度 0~1 → 压降 ×1~10）
- RO 膜：`Q_perm = A·(ΔP − Δπ)`，A 按额定通量 + 标定测试压力反推；Δπ = 0.00084 × TDS（bar）；双向（背压超过渗透压会倒灌）；浓水侧流道按线性阻力
- 泵：理想扬程曲线 `ΔP = H0 − kQ²`
- 阀/龙头：孔口方程（额定压差-流量标定 × 开度）
- TDS：沿流路按脱除率传播，支路流量加权混合，RO 浓水按质量守恒浓缩；无流入信息的位置诚实显示 N/A，不编造数值
- 求解：平滑方程粗解（least_squares）→ 硬方程 hybrd 精解 → 残差自检 <1e-6；守恒校验（总进水 = 产水 + 废水）

> **关于活性炭与 TDS**：活性炭脱除的是余氯/有机物/异味，**不脱除溶解性无机盐（TDS）**——本工具按脱除率 0 处理，TDS 笔实测可证实。元件库保留 `tds_removal` 字段，供后续余氯/污染物模型使用。

## 实测校准

1. TDS 笔测进水、纯水 TDS；250ml 杯计时（n 秒接满 → 15/n L/min）测产水流量
2. 在「结果 → 实测校准」填入，与仿真值自动对比
3. 偏差 <10% 即达标；超差时优先核对：进水压力、RO 膜型号与脱盐率、废水比阀档位

## 参数与价格来源

元件默认参数来自通用配件规格与公开测评（2026-12 查询）：什么值得买 DIY 净水器教程系列、酷安组装帖、科创论坛 RO 系统帖、京东选购指南、lefoopump 安装手册。每条 BOM 记录均标注来源。**这些是典型值不是定值**，选型后请按实际产品规格书修改（选中元件即可改）。

## 已知限制

1. **稳态不含时间**：压力桶充放、泵启停的动态过程看不到（桶在稳态里是「背压边界/死端」两种模式）
2. **泵是理想抛物线**：只能判断方向与量级；真实隔膜泵有失速区，前置堵塞的影响会被泵的压差补偿掩盖（表现为泵前压力下降，而不是产水量暴跌）
3. **接头局部阻力忽略**：三通/弯头在家用流量下压降 <0.01 bar，按同压汇流点处理
4. **厂家标称值是实验室工况**：脱盐率随温度/压力/回收率下降；进水 TDS 高于 1000 ppm 时误差增大
5. **工具是辅助设计**，不能替代实测：最终以 TDS 笔和量杯为准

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
