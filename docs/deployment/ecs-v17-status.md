# V1.7 正式封版与ECS交付验收报告

2026-12-07，Asia/Shanghai。

**V1.7功能封版：PASS。ECS受控私有应用部署：PASS。云控制台费用/安全组/旧密钥对对象管理：未完成，需控制台授权或用户确认。公网生产部署不在通过范围。**

## Release与版本边界

- Release commit：`c50e12b48a00cbb25845bf735a0ca22db45243bd`。
- annotated tag：`v1.7.0`；tag object：`0f15d0c93a696efcff216e11180e2788127b5c9c`，本地与GitHub解引用目标一致。
- [正式GitHub Release](https://github.com/ZhaoYubao005/KnowledgePilot/releases/tag/v1.7.0) 已发布，元数据targetCommitish明确为上述提交。
- 生产应用源码、原Agent、RAG、冻结评测与V1.6基线不变。实际ECS镜像内58个Python源码文件SHA256与本地Release源码逐一一致。
- 部署配置/脚本/额外验收位于`ops/v1.7-ecs-private`，是Release之上的独立工程交付；不移动正式标签，不合并main。最终ops commit以本文件所在Git提交与交付回复为准。

## 本轮测试与真实模型证据

- Release后端：619 passed、1 skipped、49 subtests，1项既存AnyIO警告；pip check通过。
- ops分支新增8项备份数据保护测试，全量627 passed、1 skipped、49 subtests（最终56.54秒）。测试路径为完整tests目录，不遍历自有临时数据目录。
- 前端31 passed，typecheck及生产构建成功；已有第三方use client构建提示保留。
- 本地真实Edge/FastAPI/Ollama/Chroma：3 passed，13.775秒。
- **真实ECS静态Web/Nginx/FastAPI容器 + 开发机真实Ollama，浏览器主流程3 passed（初轮16.204秒，0失败/重试/跳过）**：Session、真实历史、刷新、Agent、TXT上传/更新/删除、RAG、Trace/Evidence及响应式页面。
- ECS补充浏览器：真实模型auto选择calculator、展示工具结果42和实际Trace、重启服务后刷新恢复：1 passed（9.574秒），明确跳过仅恢复阶段样例。
- 停写备份恢复后，加载先前私有浏览器状态，原工具对话仍存在：1 passed（2.548秒），明确跳过仅重启阶段样例。共5个独立通过样例，分3次运行，不伪称一次运行全部5项。
- ECS补充实际HTTP：**基础30个显式请求、23项检查全部通过**，包括真实聊天、bge-m3索引、RAG Evidence、Session Memory、显式工具、模型auto工具路由、除零失败、服务重启/备份恢复后的历史与检索、恢复后文档更新删除及原目录自有资料清理。
- 经ECS SSH隧道请求真实`/api/chat`和`/api/embed`，gemma4:e2b聊天、bge-m3有限1024维向量均通过。没有模型Mock或生产硬编码答案；本次所有TXT与随机代号均为隔离验收输入。
- 最终冷启动复核在原11434实例再次复现Embedding CUDA初始化失败（19:26:44 +08:00）。增加专用11437宿主，MAX_LOADED_MODELS=1、NUM_PARALLEL=1，原服务保留；3轮强制冷加载共6次真实操作通过，并在该配置上再次通过实际ECS浏览器3项（29.748秒）及HTTP16请求/12检查。两组HTTP合计46请求/35检查，初轮并非最终模型宿主稳定性证明。底层CUDA驱动未宣称修复，尚无长期并发/长稳测试。
- 实际容器pip check通过；Nginx -t通过。初始619与627回归是在Windows开发环境执行，不能冒充Linux容器内全量pytest；ECS Linux容器运行证据是实际API/模型/浏览器/重启恢复验收。

证据目录：`docs/engineering/v1.7-release-evidence/ecs/`，包括各阶段JSON、容器检查、实际依赖快照、源码哈希、镜像来源digest与截图。私有浏览器storageState、Session capability和备份不上传GitHub；原始私有运行资料保留在本地`data/`。

## 实际环境、访问与持久化

- 独立阿里云ECS：Ubuntu22.04.5 LTS、x86_64、2vCPU；客体可见内存1736MiB，系统盘40GiB。
- Docker Engine29.1.3、Compose2.40.3；实际容器Python3.11.18。这是原生ECS Ubuntu上的Linux/amd64容器验收，不是WSL2，也不声称宿主裸Python运行验收。
- 代码和静态构建：服务器`/opt/knowledgepilot-v17`；最终活跃数据根`/srv/knowledgepilot-v17/data`，统一挂载容器`/app/data`，涵盖raw_documents、vector_store、sessions.sqlite3。
- 私有访问：[开发机本地转发页面](http://127.0.0.1:18080)。这不是ECS公网应用地址；只在SSH隧道存活时可用。
- 开发机`C:/Users/lenovo/.ssh/config`已保存`knowledgepilot-ecs`别名，引用本机新ED25519密钥；不含私钥内容。先启动专用宿主：`./scripts/ecs/start_model_host.ps1`；另开终端恢复隧道：`./scripts/ecs/tunnel.ps1 -SshHost knowledgepilot-ecs -LocalWebPort 18080 -OllamaPort 11437`。不要和已经运行的隧道争用端口。
- API127.0.0.1:8000，Nginx127.0.0.1:8080，模型反向隧道127.0.0.1:11435；ECS专用开发机Ollama为本机11437，原GUI11434保持可用，无公网模型监听。临时受限镜像下载隧道11436已关闭。
- ECS不下载或运行聊天/Embedding模型。开发机必须保持开机、专用Ollama宿主与SSH连接可用，避免其他GPU模型工作负载争抢；尚未部署24小时自动重连/独立托管模型。整机重启未执行，Docker服务重启和数据恢复已实测；整机重启后需重新建立模型隧道。

## 安全实测

- 用户通过独立Workbench确认ED25519主机指纹，严格SSH校验后登录，未跳过host identity。
- 用户误发旧私钥，未保存、复述或使用；本机生成替代密钥并限制ACL。新密钥登录成功后按精确旧公钥指纹原子撤销authorized_keys授权，最终复核旧密钥不存在；新密钥禁Agent/X11转发与PTY，保留必要TCP转发。
- SSH密码认证关闭、GatewayPorts no；root仅用于受控运维（仍允许公钥root登录，未声称最小权限多租户运维）。主机UFW启用，入站默认拒绝，仅允许22/tcp；云安全组具体规则未经控制台核对。
- docker inspect：API UID10001，Web UID101；二者privileged=false、ReadonlyRootfs=true、cap_drop ALL、no-new-privileges、unless-stopped，均无OOM；资源/PID/tmpfs/日志轮转限制生效。
- 宿主实际ss确认API/Web/模型仅回环监听；外部HTTP对8000/8080/11434/11435/11436均未获取响应。客户端TCP探测全部握手成功但HTTP超时，与宿主绑定不一致；作为中间网络/SYN代理可能性的探测限制记录，不把TCP握手判定为应用已公开，也不声称独立核实了云安全组。
- 无认证API仍不具备公网访问资格；未新增公网URL、应用身份认证、资源授权或HTTPS。不宣称公网生产就绪。host network减少容器网络隔离，适用单用户受控演示。

## 备份与恢复实测

- 停止本项目全部写容器后备份，文件`/srv/kp-backups/v17-acceptance-20261207.tar.gz`，0600/root，26886字节。
- SHA256：`8c9414f6ab6c22db842ff6f34fef91b7bc77ade2bf2f73301a79fda20c790056`。
- 恢复到全新`/srv/knowledgepilot-v17-restored-20261207`，拒绝覆盖，逐文件SHA256一致；重新挂载相同容器路径/app/data后验证真实历史、文档、RAG、浏览器以及更新/删除操作通过。不是仅做压缩包解压验证。
- 演练结束已切回原根`/srv/knowledgepilot-v17`；仅清理验收自建文档/会话。旧根、恢复根和备份均保留，用户旧知识库未打开/清空。
- 离线备份已通过SCP下载至本地`data/ecs-offsite-backup/v17-acceptance-20261207.tar.gz`并核对同一SHA256，不提交GitHub。
- 实际API/Web镜像另导出离线归档`/srv/kp-backups/v17-images-20261207.tar.gz`（226218293字节），已复制至本地`data/ecs-offsite-backup/`并校验SHA256：`115dd45ea4623a3f0508ae82bf4cfa1a3311e63c8473390a5dac26d90913f4fd`；下次可docker load后复用，避免2GiB主机再次构建。未创建付费云快照/OSS。

## 资源与构建中的实际问题

- 最终快照：API99.88MiB、CPU0.10%；Web2.086MiB、CPU0%；宿主可用1079MiB；磁盘使用5.1GiB/40GiB，剩余33GiB。这是小数据集验收后的快照，不是压力测试/生产容量承诺。
- Windows Docker Engine不可用，CLI启动器缺注册表配置；未修注册表/重装系统。前端在开发机完成构建，ECS仅构建Python运行镜像和COPY静态文件，未运行Node构建或模型。
- Docker Hub在ECS直连超时，借助严格认证、仅回环的SSH反向SOCKS通道，限制为官方Registry/Auth/Blob域名443；按官方镜像digest通过TLS验证获取，使用skopeo标准归档+docker load，未降低Docker29最低API要求或采用未知公共镜像代理。下载通道已关闭。
- ECS直连PyPI缓慢，Dockerfile新增可配置PIP_INDEX_URL（默认仍官方PyPI），本次使用阿里云公开PyPI镜像。核心依赖版本不变；实际传递依赖冻结在ecs-runtime-freeze.txt，原有锁文件未擅自改动。
- 旧Docker构建器不识别Dockerfile专用ignore，最小扩充根.dockerignore允许预构建静态文件和Nginx配置；私钥、数据、node_modules仍排除。API镜像279065111字节，Web61703383字节。
- 首次Windows临时目录权限失败、首次本地Ollama CUDA失败均保留在Release报告；附加ECS测试首次将现有Trace节点tool误写execute_tool，校对源码后只修验收断言，产品未变。不得把历史失败隐藏成一次全绿。

## 尚未完成与成本风险

1. 没有阿里云控制台/API授权，尚未实核试用剩余、账单、自动续费、附加服务、余额/费用告警及安全组来源范围；这些云管理检查为BLOCKED，不由SSH主机检查替代。
2. 旧泄露密钥已在本实例撤销；云控制台knowledgepilot-deploy对象的解绑/删除状态仍需用户清理确认。应先保留Workbench和新密钥回退，不自动重启或清空实例。阿里云官方支持在实例authorized_keys移除公钥实现撤销：[凭据管理](https://help.aliyun.com/zh/ecs/user-guide/instance-logon-credential-management)。
3. 本轮未创建额外收费资源、付费模型或升配；既有公网带宽/磁盘/安全附加服务是否产生费用需账单核对，不能宣称零费用。
4. 用户提供试用到期2027-02-17。安排：2027-02-10前核对账单/告警，02-14前确认备份与续费或释放选择，02-16前经明确授权执行。未创建自动续费/释放/提醒任务，不擅自删除实例。
5. 专用模型宿主单模型串行运行，在所测冷启动与实际ECS流程中未再复现CUDA加载崩溃，不等于长期稳定性保证。

6. 原有限制保留：无用户认证/授权、旧Agent部分异常信息、字符预算不是Token预算、非原子文档更新、Trace不作历史持久审计。当前受控单用户演示通过，不承诺公网生产或高并发容量。

独立静态代码审查发现并修正运维文档的root/普通用户权限不一致；最终复审未发现新增重要缺陷。运行测试证据由本轮实际执行记录支持，不把静态审查代替运行验收。

页面固定V1.7 DEVELOPMENT文案与Python包历史1.3.0元数据保持既有值；正式功能版本身份以Git annotated tag及核对的源码提交为准，本轮未为改显示文案修改UI。

操作入口：`ecs-private-v17.md`；源码交接：`../engineering/v1.7-source-handoff.md`；Release：`../engineering/v1.7-release.md`。
