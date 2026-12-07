# KnowledgePilot V1.7 本地 Web 工作台

前端为 React/严格 TypeScript/Vite/TanStack Query/Tailwind CSS。无生产 Mock 或后端凭据。实际接口以 V1.6 源码及验收器保存的 OpenAPI 为准。

## 本地启动

在 V1.7 worktree 启动后端（沿用现有可用环境，不改变原环境）：

```powershell
$env:PYTHONPATH = Join-Path (Get-Location) 'src'
../KnowledgePilot-v16/.venv/Scripts/python.exe -m uvicorn knowledge_pilot.api.app:app --host 127.0.0.1 --port 8000
```

上面默认数据根为本 worktree 的 data。日常使用前核对目录；如显式指定 KP_DATA_DIR，必须是你确认过的绝对路径。验收脚本自动使用全新临时根，不打开日常库。

另一个终端：

```powershell
cd frontend
npm ci
npm run dev
```

访问 http://127.0.0.1:5173。浏览器只请求同源 `/api`，Vite 将路径前缀去掉后代理至 `http://127.0.0.1:8000`。需要切换受控本地 API 时，在启动 Vite 前设置 `KP_API_TARGET`，不要把任何服务器凭据放进 VITE_ 环境变量。

实测 Node 26.3.0/npm 11.16.0，依赖版本由 package-lock.json 锁定。Windows 浏览器测试使用已有 Edge，不需要下载模型或 Chromium。其他平台需另行安装 Playwright 支持的 Chromium 并验收。

## 检查与验收

```powershell
npm run typecheck
npm test
npm run build
# 先启动 dev server，再跑浏览器路由Mock异常测试
npm run test:e2e -- tests/errors.spec.ts
```

从 worktree 根运行实际 HTTP 浏览器验收：

```powershell
../KnowledgePilot-v16/.venv/Scripts/python.exe -B scripts/verify_v17_browser.py --evidence ./data/v17-browser-sim.json
../KnowledgePilot-v16/.venv/Scripts/python.exe -B scripts/verify_v17_browser.py --evidence ./data/v17-browser-real.json --real-ollama http://127.0.0.1:11434
```

验收器自行启动自有 API、模拟上游或明确真实 Ollama、随机端口 Vite 和 Edge，使用隔离 SQLite/Chroma，并清理进程与临时数据。直接运行 real.spec.ts 而未配置这些服务会显式跳过，不构成验收。

## 产品行为和数据范围

- 默认 Workflow auto；可切 direct/rag 和普通 Agent；未提供手动 tool 编辑器，auto 仍可真实选择 calculator。
- Session ID/标题/创建时间、当前选中 ID 与主题仅存当前浏览器；不存消息正文、密码或 API Key。清空服务端历史与移除本地入口是不同操作。
- 服务端历史有界，会话列表不枚举服务器、不跨设备同步。标题来自问题开头，持有 ID 的其他人可能读取历史，共享设备请谨慎使用。
- 后端没有流式协议。页面显示准确等待状态，完整回答一次呈现。
- 409先读取最新历史，网络错误提示结果未知；只在用户显式操作后重发，可能重复推理。
- Trace/Evidence/Diagnostics来自本次实际响应，不是模型内部思考。刷新后只恢复服务端对话，不伪造历史轨迹。
- Markdown禁用HTML、不加载远程图片，链接经渲染器默认安全处理；错误消息白名单映射，不展示后端任意异常文本。
- TXT客户端严格UTF8、非空、扩展名校验，并额外限制单文件5MiB；后端只支持TXT，不宣称PDF/DOCX。

## 生产构建与部署适配

`npm run build` 生成 frontend/dist，按同源反向代理部署设计；无需给后端开放 CORS。
`deploy/nginx.local.conf.example` 是仅127.0.0.1监听的本地staging示例，未执行nginx部署或验证。构建可以在开发机完成，避免2GiB ECS同时安装构建工具和承载模型。

本轮不部署阿里云。没有认证、资源所有权隔离或HTTPS的现有后端不能直接暴露公网；反向代理配置不等于安全改造完成。公开部署应另立任务实现认证/授权/HTTPS、上传限制、运维和备份，并完成独立服务器验收。既有非原子文档更新、旧Agent部分异常回传和字符预算边界继续保留。

源码学习见 ../docs/engineering/v1.7-source-handoff.md；结果和实际证据见 ../docs/engineering/v1.7-validation.md。
