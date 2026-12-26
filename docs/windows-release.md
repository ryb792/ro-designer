# Windows 发行包

GitHub Actions 使用 `.github/workflows/windows-build.yml` 在 Windows x64 环境从源码运行测试和构建。推送 `main` 会生成可下载的构建产物，推送版本标签（例如 `v1.1.0`）会发布通过测试的 ZIP 和 SHA-256 校验文件。ZIP 内含 `RO-Designer.exe`、项目许可及第三方声明。

正式版的新增和修复写入 [更新日志](../CHANGELOG.md)。发布工作流从标签对应的 `## vX.Y.Z - YYYY-MM-DD` 小节生成 Release 说明。没有对应小节时，GitHub 会生成变更说明。

## 本机复现

在干净的 Windows x64 环境使用官方 Python 3.13 和 Node.js。构建环境包含的原生 DLL 会进入可执行文件，使用同一个 Python 发行环境构建和打包。

```powershell
npm ci --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
python -m venv .desktop-venv
.\.desktop-venv\Scripts\python.exe -m pip install -r requirements.txt pyinstaller
.\.desktop-venv\Scripts\python.exe collect_notices.py --frontend-only
.\build_desktop.ps1 -Name RO-Designer
.\.desktop-venv\Scripts\python.exe tests/smoke_windows_exe.py dist/RO-Designer.exe
.\.desktop-venv\Scripts\python.exe collect_notices.py
```

前端依赖改变时，随源码更新 `docs/frontend-notices.txt`。运行 Windows EXE，检查默认样机、离线布管、保存和重新载入。构建清单 `build/desktop/RO-Designer/PKG-00.toc` 可用于核对原生 DLL 的来源。

```powershell
Compress-Archive -LiteralPath 'dist/RO-Designer.exe','dist/THIRD-PARTY-NOTICES.txt','LICENSE' -DestinationPath 'dist/RO-Designer-Windows-x64.zip'
Get-FileHash -LiteralPath 'dist/RO-Designer-Windows-x64.zip' -Algorithm SHA256
```

GitHub Release 应指向生成发行包的源码提交。工作流校验后发布 ZIP 和对应的 SHA-256 文件。方案文件保存在用户目录，发行包只包含上述三个路径。
