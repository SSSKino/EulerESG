# Lead UP · HR Agent

Lead UP 是面向管理者的绩效谈话准备与演练工具。它根据管理者提供的员工背景、事实和谈话目标生成准备建议，支持文字或语音演练，并在结束后给出复盘与后续行动建议。生成内容供管理者核对和调整，不代替正式绩效决策。

| 步骤 | 产出 |
| --- | --- |
| Profile · 背景 | 员工角色、目标和可核对的事实 |
| Intent · 意图 | 谈话方向、绩效反馈草稿及边界 |
| Persona · 画像 | 用于演练的员工反应设定 |
| Guidance · 准备 | 谈话结构、可参考的话术和知识库依据 |
| Rehearsal · 演练 | 文字或语音对话、转写和模拟情绪轨迹 |
| Review · 复盘 | 复盘报告、改进建议和后续行动 |

前端使用 React、TypeScript 和 Vite，通过 Nginx 提供 HTTPS；后端使用 FastAPI。PostgreSQL/pgvector 保存业务数据与向量索引，PgBouncer 管理连接，Redis 提供缓存与跨实例协调。详见[工作流](docs/architecture/lead-up-workflow.md)和 [Compose 服务清单](docs/architecture/service-inventory.md)。

## 模型与配置

运行配置在 `backend/config/.env`，可从 [`.env.example`](backend/config/.env.example) 初始化。只在本地填写按量计费的千问 AI 平台 API Key，不要提交 `.env` 或粘贴到日志中。以下摘录用于核对有效配置，不要用它覆盖完整文件：

```dotenv
DASHSCOPE_BASE_URL=https://maas.qianwenaiapi.com/compatible-mode/v1
LLM_PROVIDER=bailian
MODEL_PROVIDER_MODE=platform
RAG_PROVIDER=pgvector
ASR_PROVIDER_MODE=bailian
TTS_PROVIDER=bailian
```

`bailian` 是项目内的适配器名称。共享 Base URL 可以填域名或上面的 SDK Base URL，不能填某个完整接口地址。模型服务的单独地址一般留空，由代码按协议生成；尤其不要把旧公司地址填入 `ASR_HTTP_URL`，它会覆盖录音转写的默认地址。接入方式见[千问 AI 平台官方文档](https://platform.qianwenai.com/docs/developer-guides/getting-started/introduction)。

| 用途 | 默认模型 | 接口 |
| --- | --- | --- |
| 对话、工作流与演练 | `qwen3.8-flash` | `/compatible-mode/v1/chat/completions` |
| 文档图片理解 | `qwen3-vl-plus` | `/compatible-mode/v1/chat/completions` |
| Embedding | `qwen3.7-text-embedding`（2560 维，配置批量 20） | `/compatible-mode/v1/embeddings` |
| 检索重排 | `qwen3.7-text-rerank` | `/api/v1/services/rerank/text-rerank/text-rerank` |
| 录音实时预览 | `qwen3-asr-flash-realtime` | WebSocket `/api-ws/v1/realtime` |
| 完整录音转写 | `qwen3-asr-flash` | `/compatible-mode/v1/chat/completions` |
| 语音合成 | `qwen-audio-3.1-tts-flash`（24 kHz） | `/api/v1/services/audio/tts/SpeechSynthesizer` |

平台模式下，相应功能会发送必要的内容到配置的模型接口，例如知识库分段及检索查询、对话提示与上下文、语音输入或待合成文本。使用真实业务资料之前，先确认允许的模型供应商和数据范围。

## 启动指南

在项目根目录执行。需要 Docker Engine、支持 `include` 的 Docker Compose v2，以及可访问配置的数据和模型服务。通过 Docker 启动不要求宿主机安装 Python 或 Node.js。

### 1. 检查配置和镜像

如果没有 `.env`，复制 `backend/config/.env.example` 到 `backend/config/.env`；已有文件不要覆盖。本地开发设 `APP_RUNTIME_MODE=development`，正式运行用 `production`。为了把模型调用和索引构建留在显式维护步骤，启动前设置 `KB_SYNC_ON_STARTUP=false`、`MODEL_WARMUP_ENABLED=false`。开发模式也会禁用这两项，但仍需要现成的向量索引。

设置 `FRONTEND_HTTPS_HOST` 为证书对应的域名（本地可使用带可信证书的 `localhost`），并让 `CORS_ALLOW_ORIGINS` 包含实际访问来源，例如 `https://localhost:7443`。Compose 使用已存在的外部卷 `FRONTEND_TLS_CERT_VOLUME`（默认 `docker_proxy_certs`），卷根目录需要 `server.crt` 和 `server.key`。浏览器录音需要 HTTPS 和麦克风权限。

```sh
docker compose version
docker compose --env-file backend/config/.env config --quiet
```

生产环境没有当前镜像或代码有更新时，在本机执行 `docker compose --env-file backend/config/.env build backend frontend`。开发模式构建时还需要 `frontend_dev`。后端镜像的构建上下文包含项目目录，**不要把包含私有业务文件的构建上下文发送给外部构建器或发布其镜像**。

### 2. 启动底座，确认向量索引

```sh
docker compose --env-file backend/config/.env up -d --wait postgres pgbouncer redis local_model_controller
```

仅在首次部署或当前版本需要迁移时，备份现有数据库后显式运行：

```sh
docker compose --env-file backend/config/.env run --rm --no-deps backend_migrate
```

`pgvector` 模式要求已发布且就绪的索引，按 **Embedding 模型名和向量维度** 区分。可以检查当前配置对应的索引：

```sh
docker compose --env-file backend/config/.env --profile maintenance run --rm --no-deps --entrypoint python kb_sync scripts/manage_embedding_profiles.py verify
```

若索引缺失，优先使用来源明确且匹配当前模型与维度的备份。没有备份时，可先检查知识库来源（不调用 Embedding、不写入数据库）：

```sh
docker compose --env-file backend/config/.env --profile maintenance run --rm --no-deps kb_sync --check
```

**只有在确认知识库文本可以发送给所配置的 Embedding 服务，且允许更新数据库索引后**，再运行索引同步。默认处理两个配置数据集；只校验凭据并不等于授权全库构建。

```sh
docker compose --env-file backend/config/.env --profile maintenance run --rm --no-deps kb_sync
```

### 3. 启动应用，不触发员工导入

底座健康、迁移完成且索引已就绪后，按顺序启动。`--no-deps` 避免间接触发员工同步；不应通过跳过依赖来跳过必要的迁移或索引检查。

```sh
docker compose --env-file backend/config/.env up -d --wait --no-deps backend
docker compose --env-file backend/config/.env up -d --wait --no-deps frontend
docker compose --env-file backend/config/.env ps
```

开发模式下，后端健康后先用相同的 `up -d --wait --no-deps` 命令启动 `frontend_dev`，再启动 `frontend`。Nginx 仍是浏览器入口，并代理 API、SSE 和语音 WebSocket。

访问 `https://<FRONTEND_HTTPS_HOST>:7443`（默认 HTTPS 端口，可用 `FRONTEND_HTTPS_PORT` 配置）。`/api/v1/health` 验证应用是否响应，`/api/v1/health/capabilities` 可查看索引和服务能力；它们不替代线上模型鉴权验证。

> 不要在现有数据库上无意执行整栈 `up`。`employee_sync` 在导入表存在时会以 `--exact` 模式同步，可能清理不在导入表中的员工记录；`down -v` 会删除项目管理的持久卷。

## 管理后台账号

- 使用管理员账号进入「账号管理」。开通账号需要邮箱域名在当前实例的允许名单内。仅添加白名单不会创建可登录账号，自助注册默认关闭。
- 新账号用「创建账号」；已有账号需改密，用「重置密码」；需要重新启用已停用账号，用「恢复账号」。重复创建不会覆盖已有密码。密码不要与邮箱相同，也不要在聊天或命令行参数里传输新密码。
- 编辑员工访问权限时，先等当前账号的权限加载成功，再修改或保存。若加载失败，重试即可，无需重新创建账号。

## 常见问题

| 现象 | 首先检查 |
| --- | --- |
| 后端报 `no published ready profile` | 检查当前模型和维度的索引是否已发布；旧模型的向量不能直接复用。 |
| 模型返回 `401` | 检查密钥是否属于当前网关和计费类型，不要用其他平台的密钥，也不要在日志中输出密钥。 |
| 模型请求超时 | 先检查运行容器的 DNS、TLS、代理和出口策略；独立的 `kb_sync` 与后端可能使用不同的 `NO_PROXY` 配置。 |
| 前端不健康或浏览器无法录音 | 查看 Nginx 日志，核对证书卷、访问域名、HTTPS 端口和麦克风权限。 |
| 登录被拒绝 | 检查当前部署的允许邮箱、域名及管理员设置，勿通过关闭认证来解决。 |

```sh
docker compose --env-file backend/config/.env logs --tail=100 backend frontend
```

## 开发与资料

本地开发可对照 Dockerfile 使用 Python 3.11 和 Node.js 22。安装 `backend/requirements.txt` 和 `pytest`、`pytest-asyncio` 后，可从项目根目录运行模型配置与模拟接口测试：

```sh
python -m pytest tests/test_settings_models.py tests/test_bailian_chat_transport.py tests/test_bailian_asr.py tests/test_bailian_tts.py tests/test_bosch_native_realtime_asr_service.py -q
```

在 `frontend/` 中执行 `npm ci`、`npm test` 和 `npm run build`；构建包含 TypeScript 检查。尽量用脱敏数据验证流程，不将 `.env`、员工文件或录音写入日志、截图或发布物。

- [架构图与服务拓扑](docs/architecture/README.md)
- [MinerU 文档图片理解](docs/mineru-image-understanding.md)
- [监控与链路追踪](observability/README.md)
- [隔离压测说明](loadtests/README.md)
