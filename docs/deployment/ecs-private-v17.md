# V1.7 ECS 私有部署操作与验收

此文件是可复用交付手册，不代表已经部署成功。当前实际结果见 `ecs-v17-status.md`。所有新收费资源、付费模型、规格调整均须先获用户明确批准。

## 网络与模型方案

源码 `config.py` 从同一 `KP_OLLAMA_BASE_URL` 派生 `/api/chat`、`/api/embed`；`llm/transport.py` 使用现有Ollama JSON协议，不发送第三方API Key。Embedding请求model=bge-m3、input=text，要求有限数值向量；聊天需要messages、stream=false和工具/结构化输出能力。OpenAI兼容聊天端点不等于兼容Ollama Embedding，不能直接替换为第三方云API。

选择已有SSH公钥认证连接，不引入收费网络产品：为ECS单独启动复用现有模型文件的开发机Ollama，监听127.0.0.1:11437，限制OLLAMA_MAX_LOADED_MODELS=1、OLLAMA_NUM_PARALLEL=1；原11434服务保留。SSH `-R 127.0.0.1:11435:127.0.0.1:11437` 将ECS回环端口转到开发机。ECS `GatewayPorts no`，隧道身份由现有SSH密钥认证；不要开放公网11434或11435。API经该隧道同时访问聊天和Embedding，模型参数/工具协议保持原样，无需修改应用。开发机休眠、断网或Ollama退出会使服务模型不可用，SSH keepalive只检测断线，不保证模型可用。

部署API与Web容器采用Linux host network，以访问回环隧道；API明确绑定127.0.0.1:8000，Nginx明确绑定127.0.0.1:8080，未发布Docker公网端口。host network减少网络隔离，容器能访问宿主其他本地端口；结合非root UID、drop ALL capabilities、no-new-privileges、只读根文件系统、专用数据挂载、资源限制使用。若服务器有其他敏感本地服务，须先复核，必要时另做专用桥接转发，不能无条件推广为多租户隔离方案。

浏览器使用同一SSH连接的 `-L 127.0.0.1:8080:127.0.0.1:8080`，只访问开发机本地8080。该SSH加密通道是私有演示方式，不宣称实现了应用身份认证或公网HTTPS。

## 1. 服务器连接与只读预检

只提供IP/SSH别名、用户名、本机密钥路径或Agent方式，不发送私钥原文/密码。首次连接主机指纹须通过阿里云控制台等独立渠道核对，不使用StrictHostKeyChecking=no或盲信ssh-keyscan。

上传ops分支代码到新的专用目录后执行：

```bash
bash scripts/ecs/preflight.sh
# 需要有权限的管理员另行运行并保存输出：
sudo /usr/sbin/sshd -T
sudo ufw status verbose
```

检查Ubuntu22.04、uname -m与镜像架构一致、2vCPU/2GiB、可用磁盘/内存、Docker Engine与Compose版本。查看已有容器、监听端口及磁盘，不覆盖其他服务；不执行系统重置、docker prune或自动修改SSH/防火墙。

安全组只保留必要SSH入口，优先限制为开发机出口IP；不新增公网8000/8080/11434/11435。SSH密钥认证、限制root/密码登录及允许forward的账户需与既有连接策略兼容；在备用SSH会话验证前不得改动登录方式。无云控制台授权时安全组与费用状态标为未核验。

## 2. 开发机构建与传输

先确认ECS架构，然后在Windows执行（输出目录必须全新）：

```powershell
./scripts/ecs/build_bundle.ps1 -Platform linux/amd64 -OutputDirectory D:/kp-v17-bundle
```

脚本执行生产构建、现有API Dockerfile与新增前端静态镜像构建、docker save及SHA256；不在2GiB ECS安装Node或构建依赖。`frontend/Dockerfile.production.dockerignore`限定Web构建上下文，不包含node_modules、私钥或知识库。当前镜像基底标签可变，成功构建后以iid和实际镜像digest为复现标识，不声称尚未生成的镜像已锁定。

通过已有授权SCP传输images.tar、images.sha256与ops代码到新的目录；ECS执行 `sha256sum -c images.sha256`、`docker load -i images.tar`。脚本使用本地image，启动时`--pull never --no-build`。首次系统缺Docker时另行按官方安装流程，先检查现有服务，不盲执行远程安装脚本。

## 3. 隧道、数据与启动

在开发机先保持一个终端运行专用模型宿主（不拉取模型），再在另一个终端保持隧道：

```powershell
./scripts/ecs/start_model_host.ps1
# 另一个终端；本次已配置别名knowledgepilot-ecs，可不重复传IdentityFile
./scripts/ecs/tunnel.ps1 -SshHost <已有SSH别名或用户@IP> -IdentityFile <本机密钥文件路径> -OllamaPort 11437 -LocalWebPort 18080
```

以上角括号是待授权的连接参数，不是可运行的服务器地址；没有这些信息时连接验收BLOCKED。

ECS管理员选取尚不存在的专用根目录，不能指向用户旧数据：

```bash
export KP_ECS_ROOT=/srv/knowledgepilot-v17
sudo env KP_ECS_ROOT="$KP_ECS_ROOT" bash scripts/ecs/stack.sh init
python3 scripts/ecs/model_probe.py --origin http://127.0.0.1:11435 --output /tmp/kp-model-probe.json
sudo env KP_ECS_ROOT="$KP_ECS_ROOT" bash scripts/ecs/stack.sh start
sudo env KP_ECS_ROOT="$KP_ECS_ROOT" bash scripts/ecs/stack.sh status
sudo env KP_ECS_ROOT="$KP_ECS_ROOT" bash scripts/ecs/stack.sh logs
```

init只新建目录，不接管或递归修改已有用户数据；数据子目录UID10001。持久化raw_documents、vector_store、sessions.sqlite3均在容器/app/data；备份及恢复后仍挂载相同容器路径，以保留Chroma metadata中的文档绝对路径。不要在活跃API进程外直接打开同一个Chroma库。

API限制1100MiB、1.5CPU；Web128MiB、0.25CPU；二者均非root、非特权、drop ALL、只读根、有限tmpfs、PID与轮转日志。上限不是实测用量，宿主仍需为OS/Docker/缓存保留内存；如果2GiB不够应先记录OOM并取得调整批准，而非自行升配。健康检查只代表进程存活。

## 4. 实际应用验收

打开SSH转发的 http://127.0.0.1:8080 。远程模型探测通过仍不足以完成验收，使用单独验收项目根/隔离资料逐项记录：

1. 创建Session，direct真实生成；写入每轮随机代号，再追问检验真实历史，刷新恢复。
2. 上传自有UTF8 TXT，确认列表和chunk数；RAG提问，核对实际文档事实、Evidence与Trace。
3. 更新同一文档再问新事实，不能仅检查HTTP200；完成后删除本轮创建的文档。
4. Workflow auto工具路由提问运算，检查calculator节点/结果；另外POST /api/workflow/chat显式tool参数，确认工具路径契约。原/chat兼容也需单独验收。
5. 重启服务前保留一个自有文档和会话，restart后验证Session、原文、向量检索仍存在，之后仅清理本轮创建的资料。
6. 隧道中断/模型失败要记录为模型不可用，不能用健康检查成功掩盖。不得接入Mock或硬编码生产回答。

可复用现有 `frontend/tests/real.spec.ts` 对远程私有转发执行浏览器流程：在frontend设置KP_E2E_BASE_URL=http://127.0.0.1:8080、KP_E2E_REAL=1、独立KP_E2E_ARTIFACT_DIR，执行 `npm run test:e2e -- tests/real.spec.ts`。该spec仅操作自建会话和自上传文档，不清空用户现有库；它不覆盖服务重启，步骤5必须额外完成。现有verify_v17_browser.py启动的是本地临时服务，不能把其结果当作ECS结果。

## 5. 停写备份与新目录恢复

```bash
export KP_ECS_ROOT=/srv/knowledgepilot-v17
# 新档案应放在根目录以外，父目录需预先存在且权限受控。
sudo env KP_ECS_ROOT="$KP_ECS_ROOT" bash scripts/ecs/stack.sh backup /srv/kp-backups/v17-first.tar.gz
sudo env KP_ECS_ROOT="$KP_ECS_ROOT" bash scripts/ecs/stack.sh restore /srv/kp-backups/v17-first.tar.gz /srv/knowledgepilot-v17-restored
```

backup先停止本专用Compose项目并确认无running容器，再归档全数据和逐文件SHA256，成功后恢复项目；失败保留停机状态供核查。必须保证没有其他宿主进程写入该专用目录。恢复拒绝既有目标、穿越路径、符号/硬链接、特殊文件、重复成员及超出5GiB/10万成员的归档，只恢复到新目录并逐文件校验，不切换活跃数据。

以上数据操作统一经sudo执行（root登录时可省略sudo）：专用根和标记仅root可读，数据由容器UID10001持有，不为普通主机用户放宽私有数据权限。

恢复演练还需在停写窗口切换KP_ECS_ROOT到恢复根、确认容器路径仍/app/data后启动，实际核对会话/文档/RAG，再决定保留哪个根。不要把文件哈希相等当成完整业务恢复成功。保留旧根和备份，不删除用户资料。备份含私有文本及会话，应0600、目录0700/0750；云快照/对象存储可能收费，未授权不创建。

## 6. 运维、成本与释放安排

记录 `docker stats --no-stream`、free -m、df -h、docker compose ps、ss -lnt与轮转日志；核实8000/8080/11435没有0.0.0.0或公网监听；检查重启后数据、非root用户、capabilities、rootfs与重启策略的实际docker inspect值。当前无认证，不公开部署地址。

用户提供的试用截止日2027-02-17尚待云账单核对。执行安排：2027-02-10前复核账单与余额告警、2027-02-14前完成离线备份及续费/释放决定、2027-02-16前经用户明确授权执行续费或释放；这是交付清单，不是已创建提醒或自动释放任务。未授权不得删除ECS。单纯停止实例不保证磁盘、公网IP、带宽、快照、附加安全服务均免费。

本轮未创建收费资源、付费模型或修改实例规格；不代表既有账户账单为零。尚无云控制台授权，无法实际设置费用告警、确认自动续费、试用剩余或释放策略，必须列BLOCKED。

参考官方资料：[OpenSSH转发参数](https://man.openbsd.org/ssh)、[Compose网络](https://docs.docker.com/compose/how-tos/networking/)、[Docker host网络边界](https://docs.docker.com/engine/network/drivers/host/)、[阿里云试用管理](https://www.alibabacloud.com/help/en/user-center/product-overview/learn-about-free-trials)、[ECS计费](https://www.alibabacloud.com/help/en/ecs/overview-of-billing-methods)。

## 本次已验收的离线复现入口

实际镜像归档在ECS `/srv/kp-backups/v17-images-20261207.tar.gz`，开发机副本在worktree `data/ecs-offsite-backup/`。SHA256为`115dd45ea4623a3f0508ae82bf4cfa1a3311e63c8473390a5dac26d90913f4fd`。新机器先核对SHA256，再`docker load -i v17-images-20261207.tar.gz`，使用本Compose与新数据根启动；无需再次从Docker Hub构建。数据备份独立保存，不混入镜像。

本次Dockerfile支持PIP_INDEX_URL构建参数，默认官方PyPI；ECS构建使用`--build-arg PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple`。旧构建器用`--memory=900m --cpu-quota=150000`，不支持`--cpus`。根.dockerignore与Dockerfile专用ignore均限制上下文，兼容legacy builder。

补充真实HTTP验收：`python scripts/ecs/verify_api.py --base http://127.0.0.1:18080/api --phase prepare --state <私有新状态文件> --evidence <新证据文件>`；服务重启后执行phase verify，恢复新目录后再次verify，最后cleanup仅清理该状态文件记录的自有资料。不要将状态文件、storageState或备份提交到公开仓库。

附加浏览器工具/重启验收位于frontend/tests/ecs.spec.ts，显式设置KP_ECS_E2E_URL、KP_ECS_E2E_STAGE=prepare、KP_ECS_E2E_OUTPUT私有目录及KP_ECS_SSH_HOST已配置别名；恢复后用同一输出目录及stage=restored复验。未配置ECS时明确跳过，不当作默认本地通过。

## 模型冷启动稳定性补充

最终冷加载复核又在原11434实例复现bge-m3 CUDA初始化崩溃（2026-12-07 19:26:44 +08:00，上游500）。未用重试掩盖该失败，也未修改已发布应用。采用进程隔离的专用11437宿主、一次只驻留一个模型和单请求处理，复用原模型权重，不覆盖/关闭原GUI服务；启动时仅释放本任务使用模型的缓存，不删除文件。受控演示期间避免其他11434/GPU任务争抢资源。

可复现冷启动验收：`python scripts/ecs/verify_model_cold.py --cycles 3 --output <独立证据JSON>`。该脚本仅允许专用11437回环端口，每次先卸载缓存，再实际调用聊天或Embedding，检查1024维、模型回答和/api/ps驻留数。不会下载模型或重试挑选答案。单模型设置见[Ollama官方FAQ](https://github.com/ollama/ollama/blob/main/docs/faq.mdx)。这是一项经有限冷启动和真实ECS业务复验的运行参数缓解，不声称修复CUDA驱动本身。
