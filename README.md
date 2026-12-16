# AIPROS 聆听

基于 [Tributary](https://github.com/Realmullens/tributary) 的单用户录音台。支持桌面浏览器麦克风录音、会中转写、录音档案、从录音重转、按自定义模板生成会后纪要。

## 从零部署（浏览器版）

录音台本身开源免费。**只录音、保存和导出 WAV，不用开通云服务。** 会中转写和会后总结可以分别配置。下文以阿里云百炼为例，也可以自备转写服务和兼容 Chat Completions 的模型。想试试话题地图、问答和多层纪要，请看第 5 节。

### 1. 下载并启动

预先安装 [Git](https://git-scm.com/downloads)、[Node.js 24](https://nodejs.org/) 和 [pnpm 10](https://pnpm.io/installation)，使用桌面 Chrome 或 Edge。以下命令使用 macOS／Linux 终端。先运行 `pnpm --version`，确认是 10.x，再执行：

```sh
git clone https://github.com/James19890801/aipros-listen.git
cd aipros-listen
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

保持终端运行，打开 [http://127.0.0.1:4100](http://127.0.0.1:4100)，填写姓名和电话进入。不发短信，也没有密码或验证码验证。首次点击「开始录音」时，允许浏览器使用麦克风。到这里即使没配任何模型，也可以录音和导出 WAV。

这是个人电脑上运行的单用户应用；服务只绑定回环地址，**不要公网反代或开放端口给别人登录**。默认会议数据存放在 `data/`，升级和迁移前备份此目录。原版工作室入口为 `/studios`。

录音只采集麦克风，不请求屏幕权限，也不直接采集其他网页声音。对方声音如果通过耳机播放，通常不会被麦克风录进来；用扬声器外放时，效果取决于现场和麦克风。

### 2. 在阿里云开通实时 ASR

1. 用自己的实名阿里云账号访问 [百炼控制台](https://bailian.console.aliyun.com/)。已满足开通条件的账号通常无需另买套餐；具体看 [开通说明](https://help.aliyun.com/zh/model-studio/faq-about-alibaba-cloud-model-studio)。
2. 选择**华北 2（北京）**，在「模型广场」找到 [Qwen-Audio-3.1-ASR-Flash-Streaming](https://help.aliyun.com/zh/model-studio/qwen-audio-3-1-asr-flash-streaming)，确认所在工作空间有该模型的调用权限。在 [API Key 管理](https://help.aliyun.com/zh/model-studio/get-api-key)创建百炼 API Key。**不是 RAM AccessKey，也不是阿里云另一款智能语音交互产品的 AppKey。**
3. 回到录音台，打开右上角「设置 → 转写与总结模板」。把下表里的字段填好；录音台内的转写方式应显示「云端转写」。

| 录音台字段 | 填什么 |
|---|---|
| 云端 ASR 接口类型 | 阿里云百炼 3.1 实时流式 ASR |
| ASR 完整接口地址 | `https://dashscope.aliyuncs.com/api-ws/v1/inference`（北京公共端点）；如该 Key 要求走工作空间专属域名，按 [官方接入文档](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api)填写 `https://<工作空间ID>.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference` |
| ASR 模型名 | `qwen-audio-3.1-asr-flash-streaming` |
| ASR 密钥 | 为这个工作空间创建的百炼 API Key |
| 语言提示 | 普通话为主填 `zh`；不确定可留空 |

这里按应用设置填写 `https://`；服务端会转成 `wss://` 建立流式连接。模型按阿里云 [官方价格](https://help.aliyun.com/zh/model-studio/model-pricing)计费；能否用免费额度、额度用完是否停用，由你的账号和控制台设置决定。**先跑一小段再录长会，不必先买资源包。**

### 3. 在百炼创建会后纪要智能体

如果要和项目推荐方案一致，按 [Managed Agents 快速开始](https://help.aliyun.com/zh/model-studio/managed-agents-quick-start)进入百炼控制台的 **Managed Agents**，在北京工作空间创建一个智能体，例如「会议纪要」。选择工作空间中可用的文本模型；**不用添加知识库、MCP、联网搜索或其他工具**。保存后可在百炼控制台发一段虚构会议文本试跑，再记下工作空间 ID 和 `agent_` 开头的智能体 ID。

可直接复制到智能体的系统提示词：

> 你是会议整理助手。只依据输入的会议转写和本场模板写作，不调用外部工具，不补造事实。先给一段概要，再按主题还原讨论、关键理由、分歧和明确决定。去掉语气词与重复表达，不混淆提议和结论；未定的事项保持未定。默认不附录音时间戳或原文引句。

回到录音台「设置 → 转写与总结模板」，同一表单继续填：

| 录音台字段 | 填什么 |
|---|---|
| 总结方式 | 百炼托管智能体 |
| 总结完整接口地址 | `https://<工作空间ID>.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio`，替换尖括号内的占位文字，不加 `/sessions` |
| 百炼智能体 ID | 刚创建的 `agent_…`（不是工作空间 ID，也不是普通百炼应用的 App ID） |
| 总结密钥 | 智能体所在工作空间下有调用权限的百炼 API Key |
| 新会议的默认总结模板 | 可保留默认，也可以写自己的 Markdown 结构和取舍要求 |

点击保存。若两个功能在同一个工作空间，且某个 Key 同时获准调用两项能力，可以填同一个 Key；否则分别填对应的 Key。[Managed Agents 接口与认证](https://help.aliyun.com/zh/model-studio/managed-agents-api-overview/)

如果已经有**已发布的兼容百炼应用**，也可以选择「阿里云百炼应用」，填写 [应用 API](https://help.aliyun.com/zh/model-studio/agent-and-workflow-application-api-reference) 给出的 `https://dashscope.aliyuncs.com/api/v1/apps/<APP_ID>/completion` 与对应 API Key（应用 ID 在地址里）。不想用托管智能体，也可以选择兼容 Chat Completions，填服务提供方的完整请求地址、模型名及密钥。

### 4. 录一小段验收

1. 点击「开始录音」，用不含隐私的文字说 15–30 秒，确认「原文」里边说边出字。
2. 点击「结束录音」，确认原文定稿和录音可导出。已配置纪要服务时，「会后总结」会在后台生成，完成后即可导出。
3. 没听到声音：先检查浏览器及系统麦克风权限、输入设备是否正确。听得到却没出字：检查是否处于云端转写，以及 ASR 的接口地址、模型、API Key、工作空间权限和额度。已有原文但没纪要：检查智能体 ID、工作空间地址、总结密钥和百炼额度；先在百炼控制台用同一智能体试一段虚构文本。

### 录音结束后的自动恢复

转写暂时中断时，后台从最后一个已确认的音频分片续转，逐步缩短失败片段。关闭网页后需要保持本地服务运行，重启服务也会继续处理。进度按已完成的音频分片数计算，覆盖全部分片后自动生成已配置的纪要。录音损坏或凭据失效时，请按界面提示处理。

可选的本机补转需要运行项目的本地识别服务，并给会议服务设置 `TRIBUTARY_LOCAL_ASR_PORT` 指向该服务的本机端口。开启后，百炼流式转写连续失败两次会尝试用它补齐卡住的片段。本地转写模式保持在本机处理。

### 5. 可选的会议助手

「问本场」、快捷问题和洞察、脉络里的追问会边生成边显示。配置的 Chat Completions 端点需要支持 `stream: true`、SSE 文本增量和 `[DONE]` 结束标记。临时切换会议后再回来，可以接着看正在生成的回答。只有完整回答会写入问答历史。

在左侧右键点击已结束的会议，选择「删除会议…」并确认，可永久删除本机录音、转写、纪要和关联记录。备份、手动另存的文件和外部服务中的数据不受影响。

在会议列表与正文、正文与助手之间拖动分隔条可调整宽度，双击恢复默认。界面支持中英文和明暗主题。启用会议助手后，可以在右侧查看实时洞察、跟随话题脉络、跳回原文及追问。单句润色只在点击后生成建议，保留原始转写。

1. 登录后在同一浏览器打开 [本机账号信息](http://127.0.0.1:4100/api/auth/me)，复制 `user.id`。
2. 停止服务。在启动服务的终端中设置下列环境变量，再执行 `pnpm start`。密钥通过本地密钥管理器注入。不要在地址、代码或提交记录中填写密钥。
3. 先用虚构会议验证。录音结束后，助手先整理逐字稿，再并行生成标题与短摘要、概要、章节和详细纪要。手填标题优先。没有转写时请先配置 ASR。

| 环境变量 | 用途 |
|---|---|
| `LISTEN_ASSISTANT_USER_ID` | 上述本机账号 ID。留空关闭助手，沿用原有总结配置 |
| `LISTEN_ASSISTANT_URL` | 完整的 HTTPS Chat Completions 地址，例如本机服务可用 `http://127.0.0.1:8080/v1/chat/completions` |
| `LISTEN_ASSISTANT_MODEL` | 该服务支持的文本模型名，需要支持按提示输出 JSON |
| `LISTEN_ASSISTANT_KEY` | 可选。模型服务要求认证时提供，只供服务端使用 |
| `LISTEN_ASSISTANT_HISTORY` | 默认关闭。设为 `1` 可用至多两场相关旧会议的标题、时间和短摘要辅助总结，匹配术语还可能用于流式转写 |
| `LISTEN_ASSISTANT_FOLLOW_FROM` | 可选。填写启用时刻的 Unix 毫秒数，可用 `node -p Date.now()` 获取。留空或 0 关闭行动提取。 |

开启行动提取后，从该时刻起新建的会议会将新增原话和相邻上下文发给配置的助手，独立于实时洞察开关，可能产生额外模型费用。右侧「跟进」列出有原话依据的分工，点开可回到原文。口语指代不清的条目标记为待核实。行动清单只保存在本机，不向任务平台建单或发通知。

扩展任务平台时可复用 [跟进策略](server/src/lib/follow-policy.ts)。`narrowCandidates` 先向筛选函数传递编号、名称和类型，只对入选项提供摘要，缺少摘要时回退到描述。调用方再按需查询事项记录和评论时间线，核对是否为同一轮交付。`ownerMention` 以已认证的本人身份构造人员提及，`verifiedOwnerMention` 检查平台回执中是否只提及了本人。仅在正文写入 @ 字符无法通过校验。上述函数不访问网络，开源版未绑定外部协作平台。

启用后，绑定账号使用助手生成纪要。转写服务单独配置。实时洞察默认开启，有新发言时约每分钟分析一次，脉络约每 90 秒更新一次，可在洞察设置中一并关闭。转写片段、上一轮话题图、问答上下文及选中句前后各最多三句会按功能发送给配置的模型。长会分段处理，单场可能产生多次计费请求。录音和上传前请先征得参会者同意。

**数据边界：** 录音档案、转写和纪要保存在你本机。启用云 ASR 后，音频会发给你配置的转写服务；启用云端纪要后，转写文本和模板会发给你配置的纪要服务。不要提交真实录音、会议数据库或 API Key。只想本地转写的用户，可参考 `scripts/local-sherpa-asr.py --help` 自备模型；仓库不附带模型权重。此仓库提供独立 Web 版和本地服务。

## 音频与恢复

1. 16 kHz 单声道 PCM 先落浏览器 IndexedDB。Mac 或运行服务器的本机将分片落盘、记录长度与校验值后，浏览器才清理已确认的副本。重传不会因为编号相同就丢弃不同内容。
2. 停录且分片完整后，后台封存整场 WAV 与 JSON 时间和校验清单。WAV 只包含实际录到的声音，清单记录可识别的取段边界和缺录区间。当前版本不自动删原始分片；保留两份本机文件不等于独立备份。
3. 原文与纪要持久化到本机 SQLite。「从录音重新转写」使用本机 ASR，原文完整定稿才替换；旧版本保留，可导出。新建的本地转写会议在封存后自动定稿，云转写保持原有路径。
4. 默认本机数据在 `data/`，可用 `TRIBUTARY_DATA_DIR` 指定。关闭页面、浏览器挂起或系统休眠期间，**未被采集的声音无法恢复**。备份录音档案和数据库时注意会议隐私。

## 验证

安装依赖并构建后，运行以下离线或模拟服务验收：

```sh
python3 scripts/test-local-meeting.py
python3 scripts/test-local-meeting.py --long
python3 scripts/test-local-archive.py
python3 scripts/test-rebuild-from-audio.py
python3 scripts/test-archive-final-pass.py
python3 scripts/test-managed-summary-recovery.py
node scripts/test-upload-retry.cjs
node scripts/test-follow-policy.mjs
for task in context insights map editions follow; do node "scripts/test-meeting-$task.mjs"; done
python3 scripts/test-editorial-meeting.py
python3 scripts/test-assistant-http.py
python3 scripts/test-meeting-autorecovery.py
```

可用 `TRIBUTARY_NODE` 指定 Node 路径。四小时测试是**等量合成 PCM**，不是实际麦克风连续录制的承诺。Sherpa 原声测试另需本地模型及 macOS 语音合成。

## 来源与许可证

源自 Bailey Mullens 的 [Tributary](https://github.com/Realmullens/tributary/tree/4db3923)。保留原项目 [MIT 许可证](LICENSE)及版权声明。会议录音台为独立改造版本，不代表上游项目。
