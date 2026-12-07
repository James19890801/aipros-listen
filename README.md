# 本地会议录音台 / Local Meeting Recorder

基于 [Tributary](https://github.com/Realmullens/tributary) 的单用户网页会议录音台。它能录麦克风、Chrome 标签页声音，或把两者混录；录制中逐段显示原文，停录后在原文下生成可按自定义模板改写的会议总结。

## 在本机启动

推荐 Node.js 22 或 24、pnpm 10，并使用桌面 Chrome。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

打开 `http://127.0.0.1:4100`，填写姓名和电话进入单用户录音台。电话号码用于本机单用户识别，不发短信，不应把此服务作为公网登录使用。原版工作室在 `/studios`。

点击「模型与模板」配置自己的 ASR、总结服务和模板。不配置接口也能录音与导出 WAV。支持可接收 WAV 的 multipart 接口、百炼短音频 ASR，以及兼容 Chat Completions、百炼应用和百炼托管智能体三种总结接口。没有内置密钥、账号、业务空间、模型 ID 或示例真实录音。实际录音和密钥应只留在本机。`data/` 不进入仓库。

- ASR 发送已保存的音频片段；总结只发送原文和模板到你配置的服务。不愿将会议内容发往外部，请保留接口为空或用自己控制的服务。
- Chrome 捕获其他标签页的声音必须在浏览器弹窗里授权。应用不保存屏幕视频。不共享页面声时，应用会提示当前仅录麦克风。
- 会中原文是短窗分段转写，不是逐词流式字幕。新录音以约 1 秒分片，正常情况下累积约 2 秒音频就送转写，实际等待取决于接口和网络。
- 浏览器分片先写入本机再上传。已经保存的分片可重传；关闭页面、麦克风断开或电脑休眠期间尚未采集的音频不可恢复。
- 有四小时等量合成音频验证，不等于真实麦克风连续四小时的验证。

## 验证

构建后运行 Python 3 隔离测试（Mac 上将 Node 装到 PATH）：

```sh
python3 scripts/test-local-meeting.py
python3 scripts/test-local-meeting.py --long
```

## 来源与许可证

源自 Bailey Mullens 的 [Tributary](https://github.com/Realmullens/tributary/tree/4db3923)。保留原项目 [MIT 许可证](LICENSE)及版权声明。会议录音台为独立改造版本，不代表上游项目。

