# KnowledgePilot 的 PostgreSQL 向量后端

默认运行方式无需数据库。选择 `KP_VECTOR_BACKEND=pgvector` 后，文档 API、RAG 和知识库工具共用 PostgreSQL 检索。原有 Chroma 专用评测入口继续直接打开 Chroma。pgvector 模式的会话默认保存到同一 PostgreSQL 实例的 public.kp_sessions 表。

## 会话存储与切换

Chroma 模式默认沿用本地 SQLite。可显式设置 KP_SESSION_BACKEND 为 postgres 或 sqlite 独立选择。postgres 复用 KP_POSTGRES_DSN 和 postgres 可选依赖，首次连接需允许建表。使用独立数据库隔离实例。切换前停止写入并备份数据目录与数据库。旧会话不会自动复制，切回原配置可访问原会话。数据库故障时不会自动切换存储。

会话按完整问答轮次保存为 JSONB，推理期间不持有数据库锁。写入时以会话 ID 和读取时的版本号为条件更新，清空也递增版本，避免迟到的回答覆盖新内容。设置 KP_TEST_POSTGRES_DSN 指向一次性测试库后运行 python -m pytest tests/test_postgres_sessions.py。

## 本地运行

本次验证使用 Windows、Python 3.11、PostgreSQL 16.15、pgvector 0.8.6、pgai 0.12.1 和本机 Ollama 的 bge-m3。以下命令在仓库根目录执行。先准备装有 vector 扩展文件的独立数据库和独立数据目录。初始化账号需要建表和安装扩展的权限。安装 pgai 时会在该数据库中创建或升级 ai 命名空间。

在虚拟环境中安装项目。向当前进程注入 `KP_POSTGRES_DSN`，例如让 libpq 通过本机服务配置或密码文件连接。不要把密码写入仓库。默认 Compose 镜像只安装基础依赖，下面的操作适用于本地 Python 进程。

```powershell
python -m pip install -e ".[postgres]"
$env:KP_VECTOR_BACKEND = 'pgvector'
$env:KP_DATA_DIR = Join-Path (Get-Location) 'data/pg-demo'
$env:KP_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
$env:KP_EMBED_MODEL = 'bge-m3'
# 示例使用已创建的本地数据库，凭据由 libpq 获取
$env:KP_POSTGRES_DSN = 'postgresql://kp_user@127.0.0.1:5432/kp_demo'
```

### 方案一 · 同步模式

适合本机演示。pgai 的 Python 切分器生成分块，应用逐块调用 Ollama。初始化可重复执行。

```powershell
$env:KP_PGAI_MODE = 'sync'
python -m knowledge_pilot.vector_store.postgres
python -m uvicorn knowledge_pilot.api.app:app --host 127.0.0.1 --port 8000 --workers 1
```

### 方案二 · pgai Vectorizer 队列

在两个终端设置相同的数据库、模型地址、数据目录和后端参数。先确认 Ollama 已有 bge-m3。第一个终端完成初始化并持续运行 Worker。它只消费名为 `kp_bge_m3` 的向量化任务。数据库会保存 Worker 访问 Ollama 的地址，换地址时需要重新配置向量化器。

```powershell
$env:KP_PGAI_MODE = 'worker'
python -m knowledge_pilot.vector_store.pgai_jobs setup
python -m knowledge_pilot.vector_store.pgai_jobs run
```

第二个终端启动 API。

```powershell
$env:KP_PGAI_MODE = 'worker'
python -m uvicorn knowledge_pilot.api.app:app --host 127.0.0.1 --port 8000 --workers 1
```

上传和更新通过随机任务 ID 写入临时源表 `public.kp_pgai_jobs`。pgai 触发器排队，Worker 递归切分并批量调用 Ollama。API 等待 `public.kp_pgai_vectors` 中的结果，核对分块顺序和正文，验证向量后再发布。等待上限来自 `KP_OLLAMA_READ_TIMEOUT_SECONDS`（默认 120 秒）。Worker 停止后请求会超时并返回 504。正常退出或超时会删除暂存原文，pgai 触发器清除对应的暂存向量。如进程异常终止，应在停止写入后核查暂存表和队列。

## 存储边界与回退

- 两种模式均优先按段落、换行、中文标点切分，最大 500 字符，目标重叠 100 字符。实际重叠由段落边界决定。检索使用 `vector(1024)` 的精确余弦距离，支持 document_id 过滤。应用默认是 Dense 检索，BM25 和 RRF 用于独立评测。
- 正式向量表为 `kp_document_chunks`。同一文档的旧分块删除与新分块插入在同一事务内完成，使用事务级 advisory lock。应用连接池上限为 4。单个 API 进程内的同文档更新与删除串行执行。
- 每个实例使用独立数据库，配套固定原文目录。更换 `KP_DATA_DIR` 不能隔离同一数据库的向量。文件与数据库之间没有分布式事务，暂不支持多个 API 进程共同写一套原文。正常更新失败时应用会恢复旧文件，进程或磁盘故障后需要核对原文与索引。
- 不自动迁移或双写既有 Chroma 库。要导入已有文档，保留原目录备份，在新环境重新上传 TXT，文档 ID 会重新生成。回退时停止 API 和 Worker，将后端改为 `chroma`，恢复原 `KP_DATA_DIR` 后重启。新库中独有的文档和会话不会自动复制回旧目录。
- 备份时暂停写入并等待正在执行的任务结束，备份整个数据目录和对应的 PostgreSQL 数据库。Git 备份仅含已提交的源码与历史。

## 验证与评测

将 `KP_TEST_POSTGRES_DSN` 设置为可丢弃的空测试数据库，避免指向业务库。保持本机 Ollama 可用。下列脚本会初始化表和数据库对象，Worker 验证会启动自己的子进程，测试后可直接弃用这套测试库。

```powershell
python -m pip install pytest
python -m pytest tests/test_pgvector_backend.py -q
python scripts/verify_pgvector.py
python scripts/verify_pgai_worker.py
python scripts/compare_pg_retrieval.py
```

本地验证覆盖真实 bge-m3 语义排序、文档过滤、更新替换、SQL 约束失败后的回滚、模型故障时的原文恢复，以及通过 FastAPI TestClient 执行队列模式的上传、列出、更新、Worker 停止时的 504 和删除。使用原生 PostgreSQL 验证，两条路径均未连接 ECS。

### 2026-12-14 检索对比

使用六篇冻结文本、16 条检索问题和同一 bge-m3 摘要。两组各得到 19 个分块，边界有变化。Dense 和 BM25 各最多取 5 条，RRF 常数 60，取融合结果前 3 个分块，对照原标注所涉及的文档集合计算指标。同一文档重复出现占用排名，Recall 只计一次。该口径不等同于历史分块级 MRR。

内存 Chroma 配合固定窗口的文档级 Recall@3 为 81.46%，连接池 PostgreSQL 配合 pgai 递归切分为 86.67%。差异来自 rag_001 和 rag_004。两组文档级 Hit@3 与 MRR@3 均为 1。中位检索耗时分别约 2.00 和 2.02 毫秒，包含 Dense、BM25 和融合，不含向量生成及建库。样本小且两组同时改变了存储和切分方式，无法把差异单独归因于数据库，也不能据此推断线上吞吐量。详见[逐题结果](../evaluation/pgvector-documents.json)。
