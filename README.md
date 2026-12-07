# 本地会议录音台 / Local Meeting Recorder

基于 [Tributary](https://github.com/Realmullens/tributary) 的单用户录音台。支持桌面浏览器麦克风录音、会中转写、录音档案、从录音重转、按自定义模板生成会后纪要。

## 本机启动

推荐 Node.js 22 或 24、pnpm 10、桌面 Chrome 或 Edge。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开 `http://127.0.0.1:4100`，填写姓名和电话进入录音台。不发短信，也不做密码或验证码验证。服务绑定回环地址，**不要通过公网反代暴露**。原版工作室入口在 `/studios`。

仅采集麦克风，不请求屏幕权限或直接采集标签页声音。需要录网页里的声音时，用扬声器外放，效果取决于现场和麦克风。

## 转写与总结

- 默认用自己配置的**云 ASR**。打开「模型与模板」，填写自己的 API 地址、模型和密钥。支持 WAV multipart、百炼短音频与百炼 3.1 实时流式转写。云模式会把已保存的音频发给所配置的服务；没有配置也可录音、封存和下载 WAV。
- **使用百炼 3.1 实时流式 ASR**：使用 Node.js 24，在「模型与模板」选择「阿里云百炼 3.1 实时流式 ASR」，填写模型 `qwen-audio-3.1-asr-flash-streaming`、自己的百炼 API 密钥及 [官方接口](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-websocket-api)。北京地域公共端点示例为 `https://dashscope.aliyuncs.com/api-ws/v1/inference`（服务端连接时转换成 WSS）；普通话为主可填语言提示 `zh`。会中显示流式转写，任务确认完成后把定稿写入本机。仓库不预置模型密钥或个人配置。
- 本地 ASR 是可选项。仓库不附带模型和 Python 依赖；熟悉部署的使用者可以按 `scripts/local-sherpa-asr.py --help` 自己准备 Sherpa-ONNX 模型和运行环境，在回环端口 8769 启动。Qwen MLX 复听也是可选项，不需要启用才能使用云转写。
- 总结只发送转写文本和模板给你配置的服务，支持 Chat Completions、百炼应用及百炼托管智能体。托管智能体返回较慢时后台跟踪已有回执，重启后继续取结果。更换总结模板不需要重新上传音频。
- 仓库没有密钥、账户配置、模型权重、真实录音、会议数据库。不要把它们带入提交或工单。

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
```

可用 `TRIBUTARY_NODE` 指定 Node 路径。四小时测试是**等量合成 PCM**，不是实际麦克风连续录制的承诺。Sherpa 原声测试另需本地模型及 macOS 语音合成。

## 来源与许可证

源自 Bailey Mullens 的 [Tributary](https://github.com/Realmullens/tributary/tree/4db3923)。保留原项目 [MIT 许可证](LICENSE)及版权声明。会议录音台为独立改造版本，不代表上游项目。
