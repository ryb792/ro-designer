# Windows 发行包

在干净的 Windows x64 环境使用官方 Python 3.13 和 Node.js。构建环境包含的原生 DLL 会进入可执行文件，使用同一个 Python 发行环境构建和打包。

```powershell
npm ci --prefix frontend
npm test --prefix frontend
npm run build --prefix frontend
python -m venv .desktop-venv
.\.desktop-venv\Scripts\python.exe -m pip install -r requirements.txt pyinstaller
.\.desktop-venv\Scripts\python.exe collect_notices.py --frontend-only
.\build_desktop.ps1
.\.desktop-venv\Scripts\python.exe collect_notices.py
```

前端依赖改变时，随源码更新 `docs/frontend-notices.txt`。运行 Windows EXE，检查默认样机、离线布管、保存和重新载入。构建清单 `build/desktop/RO-Designer-3D/PKG-00.toc` 可用于核对原生 DLL 的来源。

```powershell
Compress-Archive -LiteralPath 'dist/RO-Designer-3D.exe','dist/THIRD-PARTY-NOTICES.txt','LICENSE' -DestinationPath 'dist/RO-Designer-3D-win-x64.zip'
Get-FileHash -LiteralPath 'dist/RO-Designer-3D-win-x64.zip' -Algorithm SHA256
```

GitHub Release 应指向生成安装包的源码提交。上传 ZIP 并在发布说明中写入 SHA-256。方案文件保存在用户目录，发布文件仅取上述三个路径。
